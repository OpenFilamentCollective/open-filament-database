"""
What of the model's output reaches the PR.

Maintainers kept answering the same kinds of noise on #799-#831: "these fields are
empty, add them", "please confirm which page is right", "strip the tracking
parameters". The guidelines say to research those instead, or say nothing, but
the model doesn't always listen, so this is the safety net:

- ``filter_findings`` drops findings about empty fields (researching them is the
  bot's job; anything it found arrives as a suggestion) and requests to confirm or
  check something without evidence (the bot can fetch the page itself). Tracking
  parameters are stripped on merge by ``style_data.py``, so they're never news.
- ``clean_summary`` drops the same kinds of sentence from the summary, plus "I
  couldn't reach the page" (the script lists unreadable sources itself).
- Findings on ``uuid`` or ``moved_from`` are dropped: a diff can't tell a move from
  a lost UUID, and CI checks them (``ofd uuid check``, ``ofd uuid continuity``) (#877).
  So are warnings and notes elsewhere that talk about UUIDs; an error that mentions
  one in passing still counts.
- A finding or summary that cites a TDS or SDS gets a link to the filament's sheet
  URL at head (#940). A finding that can't be linked is dropped unless it is an error.
- ``verify_enrichments`` re-checks every proposed value with the same rules
  ``ofd enrich`` uses before it becomes a suggestion: the page loads, the quote is
  on it, the value is in the quote, the GTIN's check digit holds, the store exists.
"""

import re
import subprocess
from pathlib import Path, PurePosixPath

from ofd.enrich import verify as rules
from ofd.enrich.verify import Fetcher, normalize, number_in
from ofd.review.checks import ENRICHABLE
from ofd.review.context import is_uuid_pointer
from ofd.review.gitdata import ChangedFile, TreeReader
from ofd.review.jsonlines import resolve
from ofd.review.render import md_link, safe_url
from ofd.review.sustainability import is_sourced_pointer

# A finding that only asks someone else to do the checking.
_ASKS_TO_CHECK = re.compile(
    r"\b(?:please\s+)?(?:confirm|double[- ]check|verify)\b"
    r"|\bcheck (?:that|whether|if|the|each|every|it|this)\b"
    r"|\bif (?:you can|one exists|available|you have)\b",
    re.IGNORECASE,
)
_TRACKING = re.compile(r"tracking param|utm_|gclid|gad_|gbraid|stkn", re.IGNORECASE)
_ABOUT_UUID = re.compile(r"\buuid(?:s|v\d)?\b|\bmoved_from\b", re.IGNORECASE)
UUID_REASON = "UUIDs are checked by the uuid continuity workflow"

# A citation of a technical (TDS) or safety (SDS) data sheet, and which field holds it.
# The acronyms are case-sensitive: "TDs" is the plural of TD (transmission distance).
_CITES_SHEET = {
    "data_sheet_url": re.compile(
        r"\b(?-i:TDS(?:s|es)?)\b|(?<!safety )\bdata[\s-]?sheets?\b", re.IGNORECASE
    ),
    "safety_sheet_url": re.compile(
        r"\b(?-i:M?SDS(?:s|es)?)\b|\bsafety (?:data )?sheets?\b", re.IGNORECASE
    ),
}
# What comes right before a sheet that isn't there: "no datasheet", "not a TDS",
# "without the safety sheet", "isn't a datasheet".
_NEGATED = re.compile(
    r"\b(?:no|not|without|lacks?|lacking|missing|\w+n't)(?:\s+(?:a|an|the|any))?\s+$",
    re.IGNORECASE,
)
# The link is the filament's sheet, not necessarily the document the model read.
_SHEET_LABEL = {
    "data_sheet_url": "filament's datasheet",
    "safety_sheet_url": "filament's safety sheet",
}
_SHEET_TITLE = {"data_sheet_url": "Datasheets", "safety_sheet_url": "Safety sheets"}
_HAS_LINK = re.compile(r"https?://|\]\(", re.IGNORECASE)
MAX_SUMMARY_SHEETS = 5

_KNOWN_FIELDS = (
    rules.TEMPERATURE_FIELDS
    | set(rules.NUMBER_FIELDS)
    | rules.SHEET_FIELDS
    | {"enclosure", "gtin", "article_number", "purchase_links"}
)


def _empty(value) -> bool:
    return value in (None, "", [], {})


def _head_value(change: ChangedFile | None, pointer: str):
    if change is None or change.after is None:
        return None
    try:
        return resolve(change.after, pointer)
    except (KeyError, IndexError, TypeError, ValueError):
        return None


def _about_empty_field(finding: dict, change: ChangedFile | None) -> bool:
    pointer = finding.get("pointer") or ""
    field = pointer.rsplit("/", 1)[-1]
    enrichable = change is not None and field in ENRICHABLE.get(change.kind, ())
    if not (enrichable or pointer.startswith("/traits") or "/traits/" in pointer):
        return False
    return _empty(_head_value(change, pointer))


def drop_reason(finding: dict, change: ChangedFile | None) -> str | None:
    """Why a model finding shouldn't be posted, or None to keep it."""
    pointer = finding.get("pointer") or ""
    message = finding.get("message") or ""
    # Whatever the evidence: the diff shows a move as a delete plus an add, so only the
    # continuity check, which sees both trees whole, can judge a UUID (#877).
    if is_uuid_pointer(pointer):
        return UUID_REASON
    # Evidence-backed findings are judged by a script, and sustainability and mechanical
    # findings feed the gate: neither is ever dropped here.
    if finding.get("evidence") or is_sourced_pointer(pointer):
        return None
    # An error must reach the gate (E22) even if it names a UUID in passing ("the
    # certificate is for another product (UUID ...)"); anything milder that talks about
    # UUIDs is the noise of #877.
    if finding.get("severity") != "error" and _ABOUT_UUID.search(message):
        return UUID_REASON
    if _TRACKING.search(message):
        return "tracking parameters are stripped on merge"
    if _about_empty_field(finding, change):
        return "an empty field is for the bot to research, not to report"
    if finding.get("severity") != "error" and _ASKS_TO_CHECK.search(message):
        return "asks someone else to check instead of checking"
    return None


def _cited_sheets(text: str) -> list[str]:
    """``data_sheet_url`` / ``safety_sheet_url``: the sheets ``text`` refers to.

    A sheet only mentioned as missing ("no datasheet is linked") isn't cited.
    """
    return [
        field
        for field, cites in _CITES_SHEET.items()
        if any(not _NEGATED.search(text[: m.start()]) for m in cites.finditer(text))
    ]


def _filament_path(path: str) -> str | None:
    """The filament.json a file belongs to (itself, for a filament)."""
    parts = PurePosixPath(path).parts
    if len(parts) < 5 or parts[0] != "data":
        return None
    return "/".join(parts[:4]) + "/filament.json"


def _head_json(path: str, by_path: dict, head: TreeReader | None) -> dict:
    """``path`` at the PR's head: from the changed files, else from the head tree."""
    if path in by_path:
        doc = by_path[path].after
    elif head is not None:
        try:
            doc = head.json(path)
        except (subprocess.CalledProcessError, OSError):
            doc = None
    else:
        doc = None
    return doc if isinstance(doc, dict) else {}


def link_sheets(
    finding: dict, by_path: dict, head: TreeReader | None = None
) -> tuple[dict, str | None]:
    """``(finding, drop reason)``: one that cites a TDS/SDS but links nothing gets a link.

    The link is the sheet URL of the finding's filament (its own, or its variant's or
    spool's parent) at head. When there is none, a warning or note is dropped; an error
    is kept, and so are findings with evidence or on sustainability data.
    """
    message = finding.get("message") or ""
    evidence = finding.get("evidence") if isinstance(finding.get("evidence"), dict) else {}
    fields = _cited_sheets(message)
    if not fields or safe_url(evidence.get("source_url")) or _HAS_LINK.search(message):
        return finding, None
    filament = _filament_path(finding.get("path") or "")
    doc = _head_json(filament, by_path, head) if filament else {}
    links: dict[str, str] = {}
    for field in fields:
        link = md_link(_SHEET_LABEL[field], doc.get(field))
        if link and doc.get(field) not in links:
            links[doc.get(field)] = link
    if links:
        return {**finding, "message": f"{message.rstrip()} ({', '.join(links.values())})"}, None
    if (
        finding.get("severity") == "error"
        or finding.get("evidence")
        or is_sourced_pointer(finding.get("pointer") or "")
    ):
        return finding, None
    return finding, "cites a datasheet without linking it"


def filter_findings(
    findings: list[dict], changes: list[ChangedFile], head: TreeReader | None = None
) -> tuple[list, list]:
    """``(kept, dropped)``; each dropped item is ``{**finding, "dropped": reason}``.

    ``head`` is the PR's head tree, read for the parent filament of a finding that
    cites its datasheet when that filament.json isn't among the changed files.
    """
    by_path = {c.path: c for c in changes}
    kept, dropped = [], []
    for finding in findings:
        reason = drop_reason(finding, by_path.get(finding.get("path")))
        if not reason:
            finding, reason = link_sheets(finding, by_path, head)
        if reason:
            dropped.append({**finding, "dropped": reason})
        else:
            kept.append(finding)
    return kept, dropped


_SUMMARY_NOISE = re.compile(
    r"\b(?:are|is|remain|still) (?:still )?(?:empty|missing|blank|unset)\b"
    r"|\bno (?:gtin|barcode|article number|purchase links?|links?|datasheet)s? yet\b"
    r"|\bcould(?: not|n't) (?:reach|read|load|open|fetch|access|confirm|verify|find)"
    r"|\bunable to (?:reach|read|load|open|fetch|access|confirm|verify)"
    r"|\b(?:are|is|remain) unverified\b"
    r"|\bthe empty\b|\bfound no\b|\bnothing to propose\b|\bcould be sourced\b"
    r"|\bnone (?:are|were|is) (?:proposed|suggested)\b"
    r"|\b(?:have|has|did) not (?:proposed|suggested)\b"
    r"|tracking param"
    r"|\buuid(?:s|v\d)?\b|\bmoved_from\b",
    re.IGNORECASE,
)
# Sentences, and the clauses of a sentence joined by "; ".
_SENTENCE = re.compile(r"(?<=[.!?])\s+|;\s+")


def clean_summary(text: str) -> str:
    """The summary without sentences about empty fields or unreadable pages."""
    parts = [p for p in _SENTENCE.split(text.strip()) if p]
    kept = [p for p in parts if not _SUMMARY_NOISE.search(p)]
    if len(kept) == len(parts):
        return text.strip()
    out = " ".join(p if p.endswith((".", "!", "?")) else p + "." for p in kept)
    return out


def link_summary_sheets(
    text: str, changes: list[ChangedFile], head: TreeReader | None = None
) -> str:
    """The summary, plus links to the sheets it cites without linking any.

    The links are the ``data_sheet_url`` (or ``safety_sheet_url``) of the filaments the
    PR touches, at head: deduplicated, at most ``MAX_SUMMARY_SHEETS`` of each.
    """
    fields = _cited_sheets(text or "")
    if not fields or _HAS_LINK.search(text):
        return text
    by_path = {c.path: c for c in changes}
    filaments = list(dict.fromkeys(f for c in changes if (f := _filament_path(c.path))))
    if head is not None:
        try:
            head.prefetch([f for f in filaments if f not in by_path])
        except (subprocess.CalledProcessError, OSError):
            pass  # each read below then falls back to "no link"
    docs = [(path, _head_json(path, by_path, head)) for path in filaments]
    lines = []
    for field in fields:
        links: dict[str, str] = {}
        for path, doc in docs:
            url = doc.get(field)
            name = str(doc.get("name") or doc.get("id") or PurePosixPath(path).parent.name)
            link = md_link(name, url)
            if link and url not in links:
                links[url] = link
            if len(links) == MAX_SUMMARY_SHEETS:
                break
        if links:
            lines.append(f"{_SHEET_TITLE[field]}: {', '.join(links.values())}.")
    return "\n\n".join([text.rstrip(), *lines]) if lines else text


def verify_enrichment(enrichment: dict, fetcher: Fetcher, stores_dir: Path) -> str | None:
    """None when a script could confirm the proposed value, otherwise why not."""
    pointer = str(enrichment.get("pointer") or "")
    field = pointer.rsplit("/", 1)[-1]
    value = enrichment.get("value")
    if field in _KNOWN_FIELDS:
        return rules.verify(enrichment, fetcher, stores_dir)
    if "/traits/" in pointer or pointer.startswith("/traits/"):
        if value is not True:
            return "a trait is only ever proposed as true"
        return rules._verify_quoted(enrichment, fetcher)
    # Anything else (empty spool weight, TD...): the quote must be on the page and,
    # for a number or a string, hold the value.
    if problem := rules._verify_quoted(enrichment, fetcher):
        return problem
    quote = normalize(enrichment.get("source_quote") or "")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return None if number_in(value, quote) else "value is not in the quote"
    if isinstance(value, str):
        return None if normalize(value) in quote else "value is not in the quote"
    return "only numbers, text and traits can be checked"


def verify_enrichments(
    enrichments: list[dict], fetcher: Fetcher, stores_dir: Path
) -> tuple[list[dict], list[tuple[dict, str]]]:
    """``(verified, rejected)``; rejected items carry the reason, as ``Outcome`` does."""
    verified, rejected = [], []
    for enrichment in enrichments:
        try:
            problem = verify_enrichment(enrichment, fetcher, stores_dir)
        except (KeyError, TypeError, ValueError) as exc:
            problem = f"could not be checked ({exc})"
        if problem:
            rejected.append((enrichment, problem))
        else:
            verified.append(enrichment)
    return verified, rejected


def proof_candidates(enrichments: list[dict]) -> list[dict]:
    """Enrichments in the shape of ``proofs``, so applied suggestions can be proven."""
    return [
        {
            "path": e["path"],
            "pointer": e["pointer"],
            "value": e["value"],
            "source_url": e["source_url"],
            "quote": e["source_quote"],
        }
        for e in enrichments
        if e.get("source_quote") and e.get("source_url") and e.get("path") and e.get("pointer")
    ]
