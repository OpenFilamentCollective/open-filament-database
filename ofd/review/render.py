"""
Markdown for the summary comment, the inline review comments and the job summary.

The summary is one comment per PR, found by ``MARKER`` and edited in place. It is for
the contributor and says only what they need: what the PR does and what to fix. No
commit SHAs, cost, proofs or auto-merge reasoning: those are in ``job_summary`` (the
workflow run), the ``Auto-merge`` check and the ``auto-merge`` label. The AI part sits
between ``AI_START``/``AI_END`` so a free re-check after a push can keep the last model
review instead of wiping it.
"""

import json
import re
from urllib.parse import quote

from ofd.review.gitdata import ChangedFile
from ofd.review.jsonlines import line_of

MARKER = "<!-- ofd-ai-review -->"
AI_START = "<!-- ofd-ai-review:ai -->"
AI_END = "<!-- /ofd-ai-review:ai -->"

# Hidden markers: the commit the AI section reviewed, and the PR's model spend so far
# (read back by run.previous_spend for the per-PR budget).
AI_SHA = re.compile(r"<!-- ofd-ai-review:sha=([0-9a-f]{7,40}) -->")
SPEND = re.compile(r"<!-- ofd-ai-review:spent=([0-9.]+) -->")

ICONS = {"error": "🔴", "warning": "🟡", "note": "🔵"}
DOC = "docs/automated-review.md"


def quiet(text) -> str:
    """Text from the PR or the model, with @mentions defused so it can't ping anyone."""
    return re.sub(r"@(?=[A-Za-z0-9])", "@\u2060", str(text))


# Characters that would end a markdown link target early (a trailing backslash escapes
# the closing parenthesis), or let `quiet` break it.
_URL_UNSAFE = re.compile(r"[\s()<>\[\]`\"@\\]")
_URL_PARTS = re.compile(
    r"(https?://)([^/?#\s()<>\[\]`\"@\\]+)((?:[/?#].*)?)", re.IGNORECASE | re.DOTALL
)


def safe_url(url) -> str | None:
    """``url`` escaped for a markdown link target, or None if it isn't http(s).

    URLs come from the model or the PR: a ``)`` or a space would end the link early and
    let the rest of the text through as markdown, and ``quiet`` would mangle an ``@``.
    """
    match = _URL_PARTS.fullmatch(url.strip()) if isinstance(url, str) else None
    if not match:
        return None
    scheme, host, rest = match.groups()
    return scheme + host + _URL_UNSAFE.sub(lambda m: quote(m.group(), safe=""), rest)


def md_link(label: str, url) -> str:
    """``[label](url)``, or "" when ``url`` isn't a safe http(s) link."""
    target = safe_url(url)
    if not target:
        return ""
    text = re.sub(r"([\\\[\]])", r"\\\1", quiet(label))
    return f"[{text}]({target})"


def source_link(finding: dict) -> str:
    """`` · [source](url)`` for a finding whose evidence names its page."""
    evidence = finding.get("evidence")
    link = md_link("source", evidence.get("source_url")) if isinstance(evidence, dict) else ""
    return f" · {link}" if link else ""


def parse_spend(body: str) -> float:
    match = SPEND.search(body or "")
    return float(match.group(1)) if match else 0.0


SEVERITY_ORDER = {"error": 0, "warning": 1, "note": 2}


def _bullet(level: str, path: str, message: str, pointer: str = "") -> str:
    where = f"`{path}`" + (f" `{pointer}`" if pointer else "")
    return f"- {ICONS.get(level, '•')} {where}: {quiet(message)}"


def _sorted(items: list[dict], key: str) -> list[dict]:
    return sorted(items, key=lambda f: (SEVERITY_ORDER.get(f.get(key), 9), f.get("path", "")))


def _value_line(e: dict) -> str:
    """``- `/pointer` = `value` ([source](url))``: the value and where it is from, nothing else."""
    value = quiet(json.dumps(e["value"], ensure_ascii=False))
    link = md_link("source", e.get("source_url"))
    return f"- `{e['pointer']}` = `{value}`" + (f" ({link})" if link else "")


def suggestion_body(suggestion) -> str:
    sources = {e.get("source_url") for e in suggestion.enrichments} - {None, ""}
    lines = [f"Suggested from the source{'s' if len(sources) > 1 else ''}:"]
    lines += [_value_line(e) for e in suggestion.enrichments]
    lines += ["", "```suggestion", *suggestion.replacement, "```"]
    return "\n".join(lines)


def inline_comments(
    model_review: dict | None,
    outcome,
    changes: list[ChangedFile],
) -> tuple[list[dict], list[dict]]:
    """``(comments, not_placed)`` for the PR review API.

    Model findings go inline when GitHub will accept their line; the rest are
    returned so the summary can list them.
    """
    by_path = {c.path: c for c in changes}
    comments: list[dict] = []
    not_placed: list[dict] = []
    for finding in (model_review or {}).get("findings", []):
        change = by_path.get(finding.get("path"))
        line = None
        if change and change.head_text:
            line = line_of(change.head_text, finding.get("pointer") or "")
        if change is None or line not in change.commentable:
            not_placed.append(finding)
            continue
        comments.append(
            {
                "path": change.path,
                "line": line,
                "side": "RIGHT",
                "body": f"{ICONS.get(finding['severity'], '')} {quiet(finding['message'])}"
                + source_link(finding),
            }
        )
    for suggestion in outcome.suggestions if outcome else []:
        comment = {
            "path": suggestion.path,
            "line": suggestion.end_line,
            "side": "RIGHT",
            "body": suggestion_body(suggestion),
        }
        if suggestion.start_line != suggestion.end_line:
            comment["start_line"] = suggestion.start_line
            comment["start_side"] = "RIGHT"
        comments.append(comment)
    return comments, not_placed


def doc_link(result: dict, anchor: str = "") -> str:
    repo = result.get("repo") or ""
    base = f"https://github.com/{repo}/blob/main/{DOC}" if repo else DOC
    return base + (f"#{anchor}" if anchor else "")


def ai_section(result: dict) -> str:
    model = result.get("model")
    if not model:
        return ""
    reviewed = model.get("carried_from") or result["head_sha"]
    lines = [AI_START, f"<!-- ofd-ai-review:sha={reviewed} -->"]
    if model.get("error"):
        # Why is in the job summary; the contributor can't do anything about it.
        lines += ["_The AI review didn't complete._", ""]
        return "\n".join(lines + [AI_END])
    if model.get("summary", "").strip():
        lines += [quiet(model["summary"].strip()), ""]

    lines += [
        _bullet(f["severity"], f["path"], f["message"], f.get("pointer", "")) + source_link(f)
        for f in _sorted(result.get("not_placed") or [], "severity")
    ]
    inline = len(model.get("findings", [])) - len(result.get("not_placed") or [])
    suggestions = result.get("suggestion_count", 0)
    bits = []
    if inline:
        bits.append(f"{inline} comment{'s' if inline != 1 else ''}")
    if suggestions:
        bits.append(f"{suggestions} suggestion{'s' if suggestions != 1 else ''}")
    if bits:
        lines.append(f"- 💬 {' and '.join(bits)} on the diff")
    if lines[-1] != "":
        lines.append("")

    if result.get("manual"):
        lines += ["<details><summary>Data found outside the diff (add by hand)</summary>", ""]
        by_path: dict[str, list[dict]] = {}
        for enrichment, _why in result["manual"]:
            by_path.setdefault(enrichment["path"], []).append(enrichment)
        for path, enrichments in by_path.items():
            lines.append(f"`{path}`:")
            lines += [_value_line(e) for e in enrichments]
            lines.append("")
        lines += ["</details>", ""]
    return "\n".join(lines + [AI_END])


def proofs_table(result: dict) -> list[str]:
    """The changed values a script checked on the brand's site, for the job summary."""
    from ofd.automerge.proof import PROVABLE, Leaf, classify

    provable = [
        leaf
        for leaf in (Leaf(**d) for d in result.get("leaves") or [])
        if classify(leaf) == PROVABLE
    ]
    if not provable:
        return []
    proofs = result.get("proofs") or {}
    proven = sum(1 for leaf in provable if (proofs.get(leaf.key) or {}).get("ok"))
    lines = [
        f"**Changed values:** {proven} of {len(provable)} proven",
        "",
        "| Value | | Source |",
        "|---|---|---|",
    ]
    for leaf in provable:
        verdict = proofs.get(leaf.key) or {}
        value = quiet(json.dumps(leaf.after, ensure_ascii=False))
        if verdict.get("ok"):
            source = (verdict.get("proof") or {}).get("source_url")
            cell = f"✅ | {md_link('brand page', source) or 'brand page'}"
        else:
            cell = f"❌ | {quiet(verdict.get('reason') or 'no proof found')}"
        lines.append(f"| `{leaf.path}` `{leaf.pointer}` = `{value}` | {cell} |")
    return lines + [""]


def job_summary(result: dict) -> str:
    """What maintainers may want that the PR comment leaves out, for the workflow run.

    The model and its cost, why the AI review failed, the sustainability gate's
    problems (its status links here), who set a flip-flopping value when, sources
    nobody could read, and the proofs. Auto-merge's reasons are on the ``Auto-merge``
    check.
    """
    lines = [f"## AI review of #{result.get('pr')} at `{result['head_sha'][:7]}`", ""]
    model = result.get("model") or {}
    if model.get("error"):
        lines += [f"**AI review didn't complete:** {quiet(model['error'])}", ""]
    elif model.get("carried_from"):
        lines += [f"**AI review:** carried over from `{model['carried_from'][:7]}`.", ""]
    elif model:
        lines += [
            f"**AI review:** `{model.get('model', '?')}`, ${model.get('cost_usd', 0):.2f} "
            f"(${result.get('spent_usd', 0):.2f} on this PR so far).",
            "",
        ]
    else:
        lines += ["**AI review:** didn't run.", ""]

    sus = result.get("sustainability") or {}
    gate = sus.get("gate") or {}
    warnings = [
        f"- 🟡 `{entry['path']}` `{entry['pointer']}`: {quiet(w)}"
        for entry in sus.get("entries") or []
        for w in entry.get("warnings") or []
    ]
    notes = gate.get("notes") or []
    if gate.get("failures") or warnings or notes:
        lines.append(
            f"**Sustainability sources:** {gate.get('state')}, {quiet(gate.get('description'))}"
        )
        lines += [f"- {quiet(f)}" for f in gate.get("failures") or []]
        # Mechanical values: shown for the author to fix, never failing the status.
        lines += [f"- 🟡 {quiet(n)}" for n in notes]
        lines += warnings
        lines.append("")

    if result.get("flipflops"):
        lines.append("**Flip-flops:**")
        lines += [f"- `{ff['path']}`: {quiet(ff['message'])}" for ff in result["flipflops"]]
        lines.append("")

    unread = [s for s in result.get("sources") or [] if not s.get("ok")]
    if unread:
        lines.append("**Couldn't read, check by hand:**")
        for s in unread:
            # The URL comes from the PR: link it only when it is a safe http(s) target.
            url = safe_url(s["url"])
            where = f"<{url}>" if url else f"`{quiet(s['url'])}`"
            lines.append(f"- {where} ({quiet(s.get('error') or 'unreadable')})")
        lines.append("")

    lines += proofs_table(result)
    return "\n".join(lines).rstrip() + "\n"


def sustainability_section(result: dict) -> list[str]:
    """One line while the gate fails (its problems are listed in the run), and one per
    problem with a mechanical value, which never fails the gate but is the author's to fix."""
    sus = result.get("sustainability") or {}
    gate = sus.get("gate") or {}
    lines = []
    if sus.get("touched") and gate.get("state") not in (None, "success"):
        count = len(gate.get("failures") or []) or 1
        lines.append(
            f"- 🌱 The sustainability data has {count} problem{'s' if count != 1 else ''}: see "
            f"Details on the `Sustainability sources` check "
            f"([rules]({doc_link(result, 'sustainability-data')}))."
        )
    lines += [f"- 🟡 Mechanical data: {quiet(note)}" for note in gate.get("notes") or []]
    return lines


def claims_section(result: dict) -> list[str]:
    lines = []
    for brand, reps in (result.get("claimed_brands") or {}).items():
        who = ", ".join("@" + r for r in reps)
        who = f"one of {who}" if len(reps) > 1 else who
        lines.append(f"- 🏷️ `{brand}` is a claimed brand: {who} must approve this PR.")
    return lines


def flipflop_line(ff: dict) -> str:
    """A value the PR sets back to an earlier one, or one that keeps changing."""

    def shown(value) -> str:
        if value is None:
            return "(not set)"
        return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)

    values = [c.get("value") for c in ff.get("timeline") or []][-5:] + [ff.get("new_value")]
    steps = " → ".join(f"`{quiet(shown(v))}`" for v in values)
    how = "been changed back and forth" if ff.get("kind") == "revert" else "changed several times"
    return (
        f"- 🔁 `{ff['path']}`: `{ff['pointer']}` has {how} before ({steps}). "
        "Please add the source for this value to the PR description."
    )


def automerge_line(result: dict) -> list[str]:
    """One line: whether auto-merge can take this PR, from ``review_items`` (#835).

    ``result["automerge"]`` leaves out what only the Auto-merge check can judge (the
    other checks, mergeability, the hour), so this never promises more than it does.
    """
    status = result.get("automerge")
    if not status or not result.get("has_data"):
        return []
    holds = [f"{i['id']} {quiet(i['detail'])}" for i in status.get("items") or [] if not i["ok"]]
    if status.get("mode") != "on":
        verdict = "off, a maintainer merges this."
    elif holds:
        verdict = f"needs a maintainer: {'; '.join(holds[:3])}."
    else:
        verdict = (
            "can merge on its own at 22:00 Copenhagen time once every check is green "
            "(label `hold` to stop it)."
        )
    return [f"🤖 **Auto-merge:** {verdict}", ""]


def summary(result: dict, previous_ai: str = "", merge_url: str = "", editor_url: str = "") -> str:
    lines = [
        MARKER,
        f"<!-- ofd-ai-review:spent={result.get('spent_usd', 0):.2f} -->",
        "**Automated review**",
        "",
    ]
    ai = ai_section(result)
    if not ai and previous_ai:
        ai = mark_outdated(previous_ai, result["head_sha"])
    if ai:
        lines += [ai, ""]

    issues = sustainability_section(result) + claims_section(result)
    issues += [
        _bullet(f["level"], f["path"], f["message"], f.get("pointer", ""))
        for f in _sorted(result.get("findings", []), "level")
    ]
    issues += [flipflop_line(ff) for ff in result.get("flipflops") or []]
    if issues:
        lines += issues + [""]
    if editor_url and issues:
        # The web editor's feedback page: loads the PR with its review comments, for the
        # contributor (or a maintainer) to fix there. See webui/src/routes/submissions.
        # Only when there is something to fix.
        lines += [f"[✏️ Fix in the web editor]({editor_url})", ""]
    lines += automerge_line(result)
    if merge_url:
        lines.append(f"**Maintainers:** [✅ LGTM & merge]({merge_url})")
    return "\n".join(lines).rstrip() + "\n"


# What AI sections posted before the comment was trimmed for contributors still carry;
# a free re-run (a draft, say) keeps the last section, so it is scrubbed on the way.
_LEGACY = re.compile(
    r"\n<sub>[^\n]*\$[0-9.]+</sub>(?=\n)"  # model and cost footer
    r"|\n- ⚪ Couldn't read, check by hand: [^\n]*"
    r"|\n_AI review of `[0-9a-f]+`, carried over: [^\n]*\n"
    r"| _\((?:AI opinion|unverified[^\n]*?)\)_$"
    r"| \*\*\(verified on the brand's site\)\*\*$",
    re.MULTILINE,
)


def mark_outdated(section: str, head: str) -> str:
    """Flag a carried-over AI section that reviewed an older commit."""
    section = _LEGACY.sub("", section)
    match = AI_SHA.search(section)
    if match and head.startswith(match.group(1)):
        return section
    notice = "> ⚠️ **Outdated:** this AI review is of an earlier commit."
    # Replace any earlier notice rather than stacking them.
    section = re.sub(r"> ⚠️ \*\*Outdated:\*\*.*\n\n", "", section)
    head_line = AI_SHA.search(section)
    if not head_line:
        return f"{notice}\n\n{section}"
    cut = head_line.end() + 1
    return f"{section[:cut]}{notice}\n\n{section[cut:]}"


def extract_ai_section(body: str) -> str:
    start, end = body.find(AI_START), body.find(AI_END)
    if start == -1 or end == -1:
        return ""
    return body[start : end + len(AI_END)]
