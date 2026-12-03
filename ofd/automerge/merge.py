"""
Evaluate PRs and merge the eligible ones once a night, at 22:00 Copenhagen time.

Both entry points run from the base checkout and never execute anything from a PR:
its head is read as git objects, its data as JSON. ``evaluate_pr`` collects every
fact fresh (proofs are re-fetched), scores the checklist and posts the ``Auto-merge``
check run. ``sweep`` does the same, at merge time, for every PR whose eligible record
is due in tonight's window (``schedule``), then merges with the head SHA pinned so a
push in between is refused.
"""

import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ofd.automerge import record, schedule
from ofd.automerge.eligibility import (
    AUTOMERGE_LABEL,
    AUTOMERGE_LABEL_COLOR,
    AUTOMERGE_LABEL_DESCRIPTION,
    DELAY_MINUTES,
    IGNORED_CONTEXTS,
    SELF_CONTEXT,
    Eligibility,
    Snapshot,
    evaluate,
)
from ofd.automerge.proof import (
    JUDGED,
    NEW,
    PROVABLE,
    Leaf,
    classify,
    context_for,
    diff_leaves,
    verify_all,
    verify_finding,
)
from ofd.brand_claims import CLAIMS_FILE, brands_touched, load_claims
from ofd.enrich.verify import Fetcher
from ofd.review import github
from ofd.review.gitdata import TreeReader, changed_files, raw_diff
from ofd.review.jsonlines import resolve
from ofd.review.run import fetch_pr
from ofd.uuids import find_lost_uuids, iter_entities

# Kept identical to webui/src/lib/config/reviewMessages.ts (a test checks).
LGTM_MESSAGE = (
    "LGTM! Thanks for the contribution, it'll be up on SP and the dataset at about "
    "00:00 Danish time :D"
)
REVIEW_ARTIFACT = "ai-review-{pr}"
# GitHub computes ``mergeable`` lazily and starts over after every push to main: the
# first read after one is null for a few seconds. Ask again before judging E18.
MERGEABLE_TRIES = 6
MERGEABLE_WAIT_SECONDS = 2.0


def log(message: str) -> None:
    print(message, file=sys.stderr)


def settings() -> dict:
    return {
        "mode": os.environ.get("OFD_AUTOMERGE", "off").strip().lower() or "off",
        "app_id": int(os.environ.get("OFD_AUTOMERGE_APP_ID") or 0),
        "has_token": bool(os.environ.get("GH_TOKEN"))
        and bool(os.environ.get("OFD_AUTOMERGE_APP_ID")),
        "blocked": {
            u.strip()
            for u in os.environ.get("OFD_AUTOMERGE_BLOCKED_USERS", "").replace(",", " ").split()
            if u.strip()
        },
    }


# --- facts ----------------------------------------------------------------------


def settled_pull_request(repo: str, number: int) -> dict:
    """GET /pulls/{n}, re-read while GitHub is still computing ``mergeable``.

    Still null after the last try means "unknown", never "conflicting": E18 and
    ``_merge_one`` treat it as a reason to wait, not to reset the eligible clock.
    """
    pr = github.pull_request(repo, number)
    for _ in range(MERGEABLE_TRIES - 1):
        if pr.get("mergeable") is not None or pr.get("state") != "open":
            break
        time.sleep(MERGEABLE_WAIT_SECONDS)
        pr = github.pull_request(repo, number)
    return pr


def download_review(repo: str, number: int, head_sha: str) -> dict | None:
    """The newest ``ai-review-<PR>`` artifact's review.json, if it covers ``head_sha``."""
    name = REVIEW_ARTIFACT.format(pr=number)
    listing = github.api(f"repos/{repo}/actions/artifacts?name={name}&per_page=20") or {}
    artifacts = [a for a in listing.get("artifacts", []) if not a.get("expired")]
    for artifact in sorted(artifacts, key=lambda a: a["id"], reverse=True):
        proc = subprocess.run(
            ["gh", "api", f"repos/{repo}/actions/artifacts/{artifact['id']}/zip"],
            capture_output=True,
        )
        if proc.returncode != 0:
            continue
        with zipfile.ZipFile(io.BytesIO(proc.stdout)) as archive:
            if "review.json" not in archive.namelist():
                continue
            review = json.loads(archive.read("review.json"))
        if review.get("head_sha") == head_sha:
            return review
    return None


def check_states(repo: str, sha: str) -> dict[str, str]:
    """Check-run and status name -> success | neutral | skipped | pending | failure."""
    states: dict[str, str] = {}
    runs = github.api(f"repos/{repo}/commits/{sha}/check-runs?per_page=100") or {}
    for run in runs.get("check_runs", []):
        if run.get("status") != "completed":
            state = "pending"
        else:
            state = run.get("conclusion") or "failure"
            if state not in ("success", "neutral", "skipped"):
                state = "failure"
        # The newest run of a name wins.
        states[run["name"]] = state
    combined = github.api(f"repos/{repo}/commits/{sha}/status?per_page=100") or {}
    for status in combined.get("statuses", []):
        state = status.get("state")
        states[status["context"]] = state if state in ("success", "pending") else "failure"
    return states


def ruleset_contexts(repo: str, branch: str) -> list[str]:
    try:
        rules = github.api(f"repos/{repo}/rules/branches/{branch}") or []
    except github.GitHubError:
        return []
    contexts = []
    for rule in rules:
        if rule.get("type") == "required_status_checks":
            for check in (rule.get("parameters") or {}).get("required_status_checks", []):
                contexts.append(check.get("context"))
    return [c for c in contexts if c]


def _extract(repo_dir: Path, treeish: str, dest: Path) -> tuple[Path, Path]:
    """``data/`` and ``stores/`` as they are at ``treeish``, written under ``dest``."""
    archive = subprocess.run(
        ["git", "archive", "--format=tar", treeish, "data", "stores"],
        cwd=repo_dir,
        capture_output=True,
        check=True,
    )
    with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as tar:
        tar.extractall(dest, filter="data")
    return dest / "data", dest / "stores"


def merges_cleanly(repo_dir: Path, main_ref: str, head: str) -> bool | None:
    """E18 while GitHub's ``mergeable`` is null: does ``head`` merge onto main?"""
    proc = subprocess.run(
        ["git", "merge-tree", "--write-tree", main_ref, head],
        cwd=repo_dir,
        capture_output=True,
        text=True,
    )
    # Exit 1 is both "conflicts" and some errors (an unknown ref); only a conflict
    # prints the merged tree's id first.
    oid = (proc.stdout.split() or [""])[0]
    if not re.fullmatch(r"[0-9a-f]{40,64}", oid):
        return None
    return {0: True, 1: False}.get(proc.returncode)


def merged_tree_errors(repo_dir: Path, main_ref: str, head: str) -> list[str]:
    """Validate the PR as merged onto main, using main's own validators (E19).

    The merged tree is a plain folder, not a git checkout, so UUID continuity is
    compared against main's tree extracted the same way rather than through
    ``ofd uuid continuity``, which needs the data to live in a repository.
    """
    proc = subprocess.run(
        ["git", "merge-tree", "--write-tree", main_ref, head],
        cwd=repo_dir,
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        return ["does not merge cleanly onto main"]
    tree = proc.stdout.split()[0]
    with tempfile.TemporaryDirectory(prefix="ofd-automerge-") as tmp:
        data, stores = _extract(repo_dir, tree, Path(tmp, "merged"))
        base_data, base_stores = _extract(repo_dir, main_ref, Path(tmp, "main"))
        dirs = ["--data-dir", str(data), "--stores-dir", str(stores)]
        errors = []
        for args in (["validate", *dirs], ["uuid", "check", "--allow-missing-uuids", *dirs]):
            run = subprocess.run(
                [sys.executable, "-m", "ofd", *args], cwd=repo_dir, capture_output=True, text=True
            )
            if run.returncode != 0:
                # stdout ends with the verdict; stderr only with progress lines.
                tail = (run.stdout.strip() or run.stderr.strip()).splitlines()[-1:] or ["failed"]
                errors.append(f"`ofd {' '.join(args[:2])}`: {tail[0][:200]}")
        lost = find_lost_uuids(iter_entities(base_data, base_stores), iter_entities(data, stores))
        if lost:
            errors.append(
                f"`ofd uuid continuity`: {len(lost)} UUID(s) on main no longer resolve, "
                f"e.g. {lost[0].raw_uuid} ({lost[0].entity_type})"
            )
    return errors


def collect(
    repo: str,
    repo_dir: Path,
    number: int,
    review: dict | None = None,
    at_merge: bool = False,
    previous: dict | None = None,
) -> tuple[Snapshot, dict]:
    """A fresh ``Snapshot`` and the proof verdicts behind it."""
    cfg = settings()
    pr = settled_pull_request(repo, number)
    base, head, _history = fetch_pr(repo_dir, repo, pr)
    if review is None or review.get("head_sha") != head:
        review = download_review(repo, number, head)

    changes, _others = changed_files(repo_dir, base, head)
    leaves = [leaf for change in changes for leaf in diff_leaves(change)]
    base_tree = TreeReader(repo_dir, base)
    fetcher = Fetcher()
    model = (review or {}).get("model") or {}
    candidates = list(model.get("proofs") or [])
    candidates += [
        v["proof"] for v in ((review or {}).get("proofs") or {}).values() if v.get("proof")
    ]
    proofs = verify_all(
        candidates, leaves, fetcher, lambda leaf: context_for(leaf, base_tree), repo_dir / "stores"
    )

    by_path = {c.path: c for c in changes}
    finding_verdicts = []
    for finding in model.get("findings") or []:
        change = by_path.get(finding.get("path"))
        if not change or not isinstance(finding.get("evidence"), dict):
            continue
        try:
            head_value = resolve(change.after, finding.get("pointer") or "")
        except (KeyError, IndexError, TypeError, ValueError):
            head_value = None
        probe = Leaf(change.path, finding.get("pointer") or "", "modify", kind=change.kind)
        verdict = verify_finding(
            finding,
            head_value,
            change.kind,
            fetcher,
            context_for(probe, base_tree),
            repo_dir / "stores",
        )
        finding_verdicts.append({"path": change.path, "pointer": finding.get("pointer"), **verdict})

    diff = raw_diff(repo_dir, base, head)
    try:
        claims = load_claims(repo_dir / CLAIMS_FILE)
    except (OSError, ValueError):
        # Fail closed: an unreadable registry counts every touched brand as claimed.
        claims = dict.fromkeys(brands_touched([row[3] for row in diff]), ["registry unreadable"])

    main_ref = f"refs/ofd-review/{number}/base"
    snapshot = Snapshot(
        mode=cfg["mode"],
        has_token=cfg["has_token"],
        pr=pr,
        raw_diff=diff,
        review=review,
        leaves=leaves,
        proofs=proofs,
        finding_verdicts=finding_verdicts,
        claims=claims,
        checks=check_states(repo, head),
        ruleset_contexts=ruleset_contexts(repo, pr["base"]["ref"]),
        reviews=github.api_list(f"repos/{repo}/pulls/{number}/reviews?per_page=100"),
        blocked_users=cfg["blocked"],
    )
    if pr.get("mergeable") is None:
        snapshot.merges_cleanly = merges_cleanly(repo_dir, main_ref, head)
    if at_merge:
        snapshot.merged_tree_errors = merged_tree_errors(repo_dir, main_ref, head)
        snapshot.eligible_since = record.eligible_since(previous, head)
        snapshot.now = datetime.now(timezone.utc)
    return snapshot, proofs


# --- the auto-merge label ----------------------------------------------------------

# Repos where the label is known to exist, so it is looked up once per process.
_LABEL_READY: set[str] = set()


def _label_api(path: str, method: str = "GET", payload=None):
    """``github.api`` with ``OFD_LABEL_TOKEN`` when set: the workflow's GITHUB_TOKEN.

    Label events from GITHUB_TOKEN start no workflow runs. With the repo bot's token
    every flip would re-run uuid_continuity.yaml (a required check) and
    brand_signoff.yaml, whose triggers can't filter on the label's name.
    """
    token = os.environ.get("OFD_LABEL_TOKEN")
    if token:
        return github.api(path, method, payload, token=token)
    return github.api(path, method, payload)


def _missing(exc: github.GitHubError) -> bool:
    """A 404: no such label on the repo, or not on this PR.

    Matches gh's "(HTTP 404)", never a number in the path such as ``issues/404``.
    """
    return bool(re.search(r"HTTP 404|not found|does not exist", str(exc), re.IGNORECASE))


def _ensure_label(repo: str) -> None:
    if repo in _LABEL_READY:
        return
    try:
        _label_api(f"repos/{repo}/labels/{AUTOMERGE_LABEL}")
    except github.GitHubError as exc:
        if not _missing(exc):
            raise
        try:
            _label_api(
                f"repos/{repo}/labels",
                "POST",
                {
                    "name": AUTOMERGE_LABEL,
                    "color": AUTOMERGE_LABEL_COLOR,
                    "description": AUTOMERGE_LABEL_DESCRIPTION,
                },
            )
        except github.GitHubError as create_exc:
            # Another evaluation may have created it in the meantime. gh reports that
            # only as "(HTTP 422)" on stderr, so look again rather than parse it.
            try:
                _label_api(f"repos/{repo}/labels/{AUTOMERGE_LABEL}")
            except github.GitHubError:
                raise create_exc from None
    _LABEL_READY.add(repo)


def sync_label(
    repo: str, number: int, eligible: bool, mode: str, labelled: bool | None = None
) -> None:
    """Mirror the Auto-merge check in the PR list: the ``auto-merge`` label while eligible.

    Added only in mode ``on``. In any other mode nothing merges, so the label is only
    ever removed: one left from before a switch to shadow mode would promise a merge.
    A closed PR keeps the label it had, whoever merged or closed it. The check run
    decides everything: a label that can't be set is logged and never fails the
    evaluation. ``labelled`` (False: the PR is known not to carry the label) skips a
    removal that has nothing to remove.
    """
    eligible = eligible and mode == "on"
    if not eligible and labelled is False:
        return
    try:
        if eligible:
            _ensure_label(repo)
            _label_api(
                f"repos/{repo}/issues/{number}/labels", "POST", {"labels": [AUTOMERGE_LABEL]}
            )
        else:
            try:
                _label_api(f"repos/{repo}/issues/{number}/labels/{AUTOMERGE_LABEL}", "DELETE")
            except github.GitHubError as exc:
                if not _missing(exc):
                    raise
    except Exception as exc:  # a label is a convenience; the check run already stands
        action = "add" if eligible else "remove"
        log(f"#{number}: couldn't {action} the `{AUTOMERGE_LABEL}` label: {exc}")


# --- entry points -----------------------------------------------------------------


def evaluate_pr(
    repo: str, repo_dir: Path, number: int, review: dict | None, post: bool
) -> Eligibility:
    cfg = settings()
    snapshot, _proofs = collect(repo, repo_dir, number, review)
    # Proofs take minutes to fetch. An evaluation started by an AI review run doesn't
    # share the PR's concurrency group, so a `hold` (or an override label, or a switch
    # to draft) added meanwhile has its own evaluation running alongside, which may
    # finish first: judge the labels as they are now, not as collected.
    fresh = github.pull_request(repo, number)
    snapshot.pr = {**snapshot.pr, "labels": fresh.get("labels", []), "draft": fresh.get("draft")}
    result = evaluate(snapshot)
    # The head may have moved too: then this record is stale.
    if fresh["head"]["sha"] != result.head_sha:
        log(f"#{number}: superseded by a newer push; not recording")
        return result
    if post and cfg["mode"] in ("shadow", "on"):
        previous = record.latest(repo, result.head_sha, cfg["app_id"])
        record.write(repo, result, previous, cfg["mode"])
        labelled = AUTOMERGE_LABEL in {label.get("name") for label in fresh.get("labels", [])}
        sync_label(repo, number, result.eligible, cfg["mode"], labelled)
    for item in result.items:
        log(f"#{number}: {'ok ' if item.ok else 'NO '} {item.id} {item.detail}")
    return result


def _merge_reason(snapshot: Snapshot, repo_dir: Path) -> str:
    """One line for the LGTM comment: what made this PR safe to merge unseen."""
    kinds = [classify(leaf) for leaf in snapshot.leaves]
    provable = [leaf for leaf, kind in zip(snapshot.leaves, kinds, strict=True) if kind == PROVABLE]
    added = kinds.count(NEW)
    judged = kinds.count(JUDGED)
    parts = []
    if added:
        parts.append(
            f"{added} new entr{'ies' if added != 1 else 'y'} passed the validators and the AI review"
        )
    if judged:
        parts.append(f"{judged} changed value(s) passed the AI review")
    if provable:
        sites = context_for(provable[0], TreeReader(repo_dir, "HEAD")).brand_site
        site = ", ".join(sites) or "the brand's site"
        parts.append(f"every changed value was verified against {site}")
    return "; ".join(parts or ["every check passed"]) + "; see the Auto-merge check."


def checks_only_pending(checks: dict[str, str]) -> bool:
    """True when every check that isn't green is merely still running."""
    not_green = [
        state
        for name, state in checks.items()
        if name != SELF_CONTEXT
        and name not in IGNORED_CONTEXTS
        and state not in ("success", "neutral", "skipped")
    ]
    return bool(not_green) and all(state == "pending" for state in not_green)


def _merge_one(
    repo: str, repo_dir: Path, pr: dict, cfg: dict, dry_run: bool, window: datetime | None
) -> str:
    """Merge ``pr`` if it is due. ``window`` is tonight's 22:00, or None to merge
    anything eligible for an hour (a maintainer's ``--ignore-window`` sweep)."""
    number, sha = pr["number"], pr["head"]["sha"]
    previous = record.latest(repo, sha, cfg["app_id"])
    since = record.eligible_since(previous, sha)
    # A label from an earlier head whose new head never got a record (its AI review
    # failed, or its evaluation did), or from before a switch to shadow mode.
    labelled = AUTOMERGE_LABEL in {label.get("name") for label in pr.get("labels", [])}
    if labelled and not dry_run and (since is None or cfg["mode"] != "on"):
        sync_label(repo, number, False, cfg["mode"])
    if since is None:
        return "not eligible"
    # Not due yet: come back later. Evaluating now would fail E20 and record "not
    # eligible", which ends the streak for good (#890).
    due = since + timedelta(minutes=DELAY_MINUTES)
    if window is not None and due > window:
        return f"waiting for {schedule.describe(schedule.merge_time(since))}"
    if datetime.now(timezone.utc) < due:
        return f"waiting until {due:%H:%M} UTC"
    snapshot, _ = collect(repo, repo_dir, number, at_merge=True, previous=previous)
    result = evaluate(snapshot, at_merge=True)
    if not result.eligible:
        # GitHub still computing mergeability is not a reason the PR needs a maintainer:
        # recording it would end the streak, and nothing re-evaluates an idle PR (#928).
        failed = {i.id for i in result.failures}
        if snapshot.pr.get("mergeable") is None and failed <= {"E18", "E20"}:
            return "waiting: GitHub has not computed mergeability yet"
        # Checks still running (a label change re-runs some of them) are not a reason
        # either: wait for them rather than end the streak.
        if failed == {"E16"} and checks_only_pending(snapshot.checks):
            return "waiting: checks are still running"
        if not dry_run:
            record.write(repo, result, previous, cfg["mode"])
            sync_label(repo, number, False, cfg["mode"])
        return "no longer eligible: " + "; ".join(f"{i.id} {i.detail}" for i in result.failures)
    if cfg["mode"] != "on" or dry_run:
        return "would merge"

    # Last look: a push or a `hold` in the last few seconds still wins.
    fresh = github.pull_request(repo, number)
    labels = {label["name"] for label in fresh.get("labels", [])}
    if fresh["head"]["sha"] != sha or "hold" in labels:
        return "changed at the last moment"
    try:
        github.api(
            f"repos/{repo}/pulls/{number}/merge", "PUT", {"sha": sha, "merge_method": "merge"}
        )
    except github.GitHubError as exc:
        return f"GitHub refused the merge: {exc}"
    github.api(
        f"repos/{repo}/issues/{number}/comments",
        "POST",
        {"body": f"{LGTM_MESSAGE}\n\n<sub>Auto-merged: {_merge_reason(snapshot, repo_dir)}</sub>"},
    )
    return "merged"


def sweep(
    repo: str, repo_dir: Path, dry_run: bool = False, ignore_window: bool = False
) -> dict[int, str]:
    cfg = settings()
    if cfg["mode"] not in ("shadow", "on"):
        log("auto-merge is off")
        return {}
    now = datetime.now(timezone.utc)
    window = schedule.window_start(now)
    if ignore_window:
        window = None
    elif window is None and dry_run:
        # A daytime preview answers "what merges tonight?"; PRs due by then but not
        # yet an hour old show as "waiting until".
        window = schedule.next_window(now)
        log(f"dry run: previewing the {schedule.describe(window)} sweep")
    elif window is None:
        log("outside the nightly merge window; nothing to do")
        return {}
    outcome: dict[int, str] = {}
    for pr in github.api_list(f"repos/{repo}/pulls?state=open&per_page=100"):
        if pr.get("draft"):
            continue
        try:
            outcome[pr["number"]] = _merge_one(repo, repo_dir, pr, cfg, dry_run, window)
        except Exception as exc:  # one broken PR must not stop the sweep
            outcome[pr["number"]] = f"error: {exc}"
        if outcome[pr["number"]] != "not eligible":
            log(f"#{pr['number']}: {outcome[pr['number']]}")
    return outcome
