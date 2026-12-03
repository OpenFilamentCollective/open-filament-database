"""Tests for the automated PR review (ofd/review).

Every case builds a throwaway git repo, commits a "base" and a "PR head", and runs
the review tiers on the two SHAs, the same way CI does. Cases are anchored to the
PRs whose hand-fixes motivated them.
"""

import json
import os
import re
import subprocess

import pytest

from ofd.review.checks import MaterialStats, run_checks
from ofd.review.flipflop import _MISSING, Change, FlipFlop, detect
from ofd.review.gitdata import TreeReader, changed_files
from ofd.review.jsonlines import line_of, pointer_lines
from ofd.review.render import extract_ai_section, inline_comments, summary
from ofd.review.suggest import Suggestion, build_suggestions

PLA = "data/acme/PLA"


class Repo:
    def __init__(self, path):
        self.path = path
        self._git("init", "-q", "-b", "main")

    def _git(self, *args, author="Alice"):
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": author,
            "GIT_AUTHOR_EMAIL": f"{author.lower()}@example.com",
            "GIT_COMMITTER_NAME": author,
            "GIT_COMMITTER_EMAIL": f"{author.lower()}@example.com",
        }
        return subprocess.run(
            ["git", *args], cwd=self.path, env=env, check=True, capture_output=True, text=True
        ).stdout.strip()

    def write(self, rel, obj):
        target = self.path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    def commit(self, author="Alice", message="change"):
        self._git("add", "-A")
        self._git("commit", "-q", "--allow-empty", "-m", message, author=author)
        return self._git("rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path):
    return Repo(tmp_path)


def review(repo, base, head):
    changes, _ = changed_files(repo.path, base, head)
    findings = run_checks(changes, TreeReader(repo.path, base), TreeReader(repo.path, head))
    return changes, findings


def rules(findings):
    return sorted(f.rule for f in findings)


def filament(fid="basic", **extra):
    return {"id": fid, "name": fid.title(), "density": 1.24, "diameter_tolerance": 0.02, **extra}


TEMPLATE = {
    "min_print_temperature": 190,
    "max_print_temperature": 230,
    "min_bed_temperature": 50,
    "max_bed_temperature": 70,
}


# --- checks ---------------------------------------------------------------------


def test_template_temperatures_shared_by_many_brands_are_flagged(repo):
    """#699: 51 ROSA3D lines shipped with the generic PLA values."""
    for i in range(10):
        repo.write(f"data/brand{i}/PLA/basic/filament.json", filament(**TEMPLATE))
    base = repo.commit()
    repo.write(f"{PLA}/new/filament.json", filament("new", **TEMPLATE))
    head = repo.commit()
    _, findings = review(repo, base, head)
    assert rules(findings) == ["template_values"]
    assert "10 brands" in findings[0].message


def test_vendor_temperatures_are_not_flagged(repo):
    for i in range(10):
        repo.write(f"data/brand{i}/PLA/basic/filament.json", filament(**TEMPLATE))
    base = repo.commit()
    repo.write(
        f"{PLA}/new/filament.json", filament("new", **{**TEMPLATE, "max_bed_temperature": 60})
    )
    head = repo.commit()
    assert review(repo, base, head)[1] == []


def test_changed_id_is_an_error(repo):
    """#235: "We don't ever change IDs, they are atomic"."""
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", {**filament(), "id": "basic_pla"})
    head = repo.commit()
    _, findings = review(repo, base, head)
    assert rules(findings) == ["identity_changed"]
    assert findings[0].level == "error"
    assert findings[0].pointer == "/id"


UUID_A = "1a1e7651-0000-4000-8000-000000000001"
UUID_B = "5d65d84c-830a-4a8f-afe6-b8fbce4f7cb0"


def test_uuid_changes_are_left_to_the_continuity_check(repo):
    """#877: the review can't tell a lost UUID from one recorded in `moved_from`."""
    path = f"{PLA}/basic/filament.json"
    repo.write(path, filament(uuid=UUID_A))
    base = repo.commit()
    repo.write(path, filament(uuid=UUID_B, moved_from=[UUID_A]))
    head = repo.commit()
    assert review(repo, base, head)[1] == []


def test_deleting_or_moving_an_entity_is_not_a_finding(repo):
    """With --no-renames every move is a delete: #877 got 9 false warnings for merges."""
    old = f"{PLA}/silk/aluminum_silver/variant.json"
    repo.write(old, {"id": "aluminum_silver", "name": "Aluminum Silver", "uuid": UUID_B})
    repo.write(f"{PLA}/basic/black/variant.json", {"id": "black", "name": "Black"})
    base = repo.commit()
    (repo.path / old).unlink()
    (repo.path / f"{PLA}/basic/black/variant.json").unlink()
    repo.write(
        f"{PLA}/silk/aluminium_silver/variant.json",
        {
            "id": "aluminium_silver",
            "name": "Aluminium Silver",
            "uuid": UUID_A,
            "moved_from": [UUID_B],
        },
    )
    head = repo.commit()
    changes, findings = review(repo, base, head)
    assert sorted(c.status for c in changes) == ["A", "D", "D"]
    assert [f for f in findings if f.level != "hint"] == []


def test_uuid_and_moved_from_are_not_for_the_model_to_judge():
    from ofd.automerge.proof import Leaf
    from ofd.review.context import values_section

    path = f"{PLA}/silk/aluminium_silver/variant.json"
    leaves = [
        Leaf(path, "/moved_from", "add", None, [UUID_B], "variant", "M"),
        Leaf(path, "/moved_from/1", "add", None, UUID_B, "variant", "M"),
        Leaf(path, "/name", "modify", "Silver", "Aluminium Silver", "variant", "M"),
    ]
    from ofd.automerge.proof import HUMAN, JUDGED, classify

    # Claiming an old UUID is a maintainer's call: nothing else checks it is true.
    assert [classify(leaf) for leaf in leaves] == [HUMAN, HUMAN, JUDGED]
    text = values_section(leaves)
    judged = text.split("## Judged by you alone", 1)[1].split("## Needs a maintainer")[0]
    assert "`/name`" in judged
    assert "moved_from" not in judged


def test_collapsed_multicolor_hex_is_flagged_once(repo):
    """#327: eight ColorMorph variants lost their second colour."""
    path = f"{PLA}/colormorph/colormorph_blue_green/variant.json"
    repo.write(
        path,
        {
            "id": "colormorph_blue_green",
            "name": "ColorMorph Blue & Green",
            "color_hex": ["#0000FF", "#00FF00"],
        },
    )
    base = repo.commit()
    repo.write(
        path,
        {"id": "colormorph_blue_green", "name": "ColorMorph Blue & Green", "color_hex": "#0000FF"},
    )
    head = repo.commit()
    assert rules(review(repo, base, head)[1]) == ["multicolor_collapsed"]


def test_new_dual_color_with_one_hex_is_flagged(repo):
    """#373: "Dual Color Gold to Purple" with a single hex."""
    base = repo.commit()
    repo.write(
        f"{PLA}/silk/gold_purple/variant.json",
        {"id": "gold_purple", "name": "Dual Color Gold Purple", "color_hex": "#FFD700"},
    )
    head = repo.commit()
    assert "multicolor_single_hex" in rules(review(repo, base, head)[1])


def test_identical_tds_and_sds_and_shop_page_sheet(repo):
    """#323 (same link twice) and #337 (store listing as a datasheet)."""
    base = repo.commit()
    url = "https://shop.example.com/products/pla?variant=1"
    repo.write(f"{PLA}/basic/filament.json", filament(data_sheet_url=url, safety_sheet_url=url))
    head = repo.commit()
    found = rules(review(repo, base, head)[1])
    assert found.count("sheet_url_is_shop_page") == 2
    assert "sheet_urls_identical" in found


def test_nonstandard_diameter_is_flagged(repo):
    base = repo.commit()
    repo.write(f"{PLA}/basic/black/sizes.json", [{"filament_weight": 1000, "diameter": 1.25}])
    head = repo.commit()
    assert rules(review(repo, base, head)[1]) == ["nonstandard_diameter"]


def test_trait_hint_from_name(repo):
    base = repo.commit()
    repo.write(
        f"{PLA}/silk/gold/variant.json", {"id": "gold", "name": "Gold", "color_hex": "#FFD700"}
    )
    head = repo.commit()
    _, findings = review(repo, base, head)
    assert rules(findings) == ["trait_from_name"]
    assert "silk" in findings[0].message
    assert findings[0].level == "hint"  # a research lead for the model, never posted


def test_material_stats_ignore_small_samples(repo):
    repo.write(f"{PLA}/basic/filament.json", filament(**TEMPLATE))
    sha = repo.commit()
    stats = MaterialStats(TreeReader(repo.path, sha))
    assert stats.templates["PLA"] == {}
    assert stats.bounds == {}


# --- flip-flops -----------------------------------------------------------------


def test_setting_a_value_back_is_a_flip_flop(repo):
    """Inland Silk PLA's max nozzle went 230 <-> 220 depending on the source (#670)."""
    path = f"{PLA}/silk/filament.json"
    repo.write(path, filament("silk", max_print_temperature=230))
    repo.commit(author="Alice")
    repo.write(path, filament("silk", max_print_temperature=220))
    base = repo.commit(author="Bob")
    repo.write(path, filament("silk", max_print_temperature=230))
    head = repo.commit(author="Carol")

    changes, _ = changed_files(repo.path, base, head)
    found = detect(repo.path, base, changes)
    assert [(f.pointer, f.kind) for f in found] == [("/max_print_temperature", "revert")]
    assert "Bob" in found[0].describe()


def test_an_absent_value_serialises_as_null():
    """asdict deep-copies the sentinel, which then crashed json.dumps (#773)."""
    flip = FlipFlop("f.json", "/a", "revert", _MISSING, [Change(_MISSING, "Alice", "a" * 7, "")])
    data = json.loads(json.dumps(flip.to_dict()))
    assert data["new_value"] is None
    assert data["timeline"][0]["value"] is None
    assert "(absent)" in data["message"]


def test_bot_churn_is_not_a_flip_flop(repo):
    """The slicer-mapping job cycles ids on its own; that is not a human dispute."""
    path = f"{PLA}/basic/filament.json"
    repo.write(path, filament(slicer_id="abs"))
    repo.commit(author="Alice")
    repo.write(path, filament(slicer_id="GFB99"))
    base = repo.commit(author="github-actions[bot]")
    repo.write(path, filament(slicer_id="abs"))
    head = repo.commit(author="Carol")

    changes, _ = changed_files(repo.path, base, head)
    assert detect(repo.path, base, changes) == []


def test_a_fresh_value_is_not_a_flip_flop(repo):
    path = f"{PLA}/basic/filament.json"
    repo.write(path, filament(max_print_temperature=230))
    base = repo.commit()
    repo.write(path, filament(max_print_temperature=215))
    head = repo.commit(author="Bob")
    changes, _ = changed_files(repo.path, base, head)
    assert detect(repo.path, base, changes) == []


# --- json lines -----------------------------------------------------------------


def test_pointer_lines_map_members_and_items():
    text = json.dumps({"a": 1, "b": [{"c": 2}, 3]}, indent=2)
    lines = pointer_lines(text)
    assert lines["/a"] == 2
    assert lines["/b/0/c"] == 5
    assert line_of(text, "/b/0/missing") == 4


# --- suggestions ----------------------------------------------------------------


def _added_filament(repo, obj):
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", obj)
    head = repo.commit()
    changes, _ = changed_files(repo.path, base, head)
    return changes


def test_enrichment_becomes_a_suggestion_in_schema_order(repo):
    changes = _added_filament(
        repo, {"id": "basic", "name": "Basic", "density": 1.24, "diameter_tolerance": 0.02}
    )
    enrichment = {
        "path": f"{PLA}/basic/filament.json",
        "pointer": "/max_print_temperature",
        "value": 220,
        "source_url": "https://example.com/tds.pdf",
        "confidence": "high",
    }
    outcome = build_suggestions([enrichment], changes)
    assert outcome.rejected == [] and outcome.manual == []
    [suggestion] = outcome.suggestions
    # Inserted after diameter_tolerance (schema order), which gains a comma.
    assert suggestion.replacement == [
        '  "diameter_tolerance": 0.02,',
        '  "max_print_temperature": 220',
    ]
    assert (suggestion.start_line, suggestion.end_line) == (5, 5)


def test_enrichment_that_breaks_the_schema_is_rejected(repo):
    changes = _added_filament(
        repo, {"id": "basic", "name": "Basic", "density": 1.24, "diameter_tolerance": 0.02}
    )
    bad = [
        {
            "path": f"{PLA}/basic/filament.json",
            "pointer": "/density",
            "value": "heavy",
            "source_url": "https://x.example/",
            "confidence": "high",
        },
        {
            "path": f"{PLA}/basic/filament.json",
            "pointer": "/max_print_temperature",
            "value": 220,
            "source_url": "http://x.example/",
            "confidence": "high",
        },
        {
            "path": "data/other/brand.json",
            "pointer": "/name",
            "value": "X",
            "source_url": "https://x.example/",
            "confidence": "high",
        },
    ]
    outcome = build_suggestions(bad, changes)
    assert outcome.suggestions == []
    reasons = sorted(why for _, why in outcome.rejected)
    assert reasons[0].startswith("fails the schema")
    assert reasons[1] == "no https source"
    assert reasons[2] == "not a file this PR adds or changes"


# --- rendering ------------------------------------------------------------------


def test_summary_keeps_the_previous_ai_section_on_a_free_rerun():
    first = summary(
        {
            "pr": 1,
            "head_sha": "a" * 40,
            "findings": [],
            "model": {"model": "m", "cost_usd": 0.1, "summary": "Looks good.", "findings": []},
        }
    )
    rerun = summary(
        {"pr": 1, "head_sha": "b" * 40, "findings": [], "model": None}, extract_ai_section(first)
    )
    assert "Looks good." in rerun
    # Carried over from commit a…, so it says it's outdated, once, however often it's carried.
    assert "> ⚠️ **Outdated:** this AI review is of an earlier commit.\n" in rerun
    again = summary(
        {"pr": 1, "head_sha": "c" * 40, "findings": [], "model": None}, extract_ai_section(rerun)
    )
    assert again.count("**Outdated:**") == 1
    assert "aaaaaaa" not in visible(again) and "ccccccc" not in visible(again)


def test_model_text_cannot_ping_people():
    text = summary(
        {
            "pr": 1,
            "head_sha": "a" * 40,
            "findings": [],
            "model": {"model": "m", "cost_usd": 0, "summary": "Thanks @octocat", "findings": []},
        }
    )
    assert "@octocat" not in text
    assert "octocat" in text


def test_spend_marker_round_trips():
    from ofd.review.render import parse_spend

    text = summary({"pr": 1, "head_sha": "a" * 40, "findings": [], "spent_usd": 1.5})
    assert parse_spend(text) == 1.5


def visible(markdown: str) -> str:
    """What a reader sees: the comment without its hidden markers."""
    return re.sub(r"<!--.*?-->", "", markdown)


def test_the_comment_shows_no_cost_model_commit_or_run():
    merge = "https://ofd.example/review/merge/1"
    text = summary(
        {
            "pr": 1,
            "repo": "o/r",
            "head_sha": "a" * 40,
            "has_data": True,
            "findings": [],
            "spent_usd": 0.02,
            "model": {
                "model": "claude-haiku-5-5",
                "cost_usd": 0.02,
                "summary": "Fine.",
                "findings": [],
            },
        },
        merge_url=merge,
    )
    assert [line for line in visible(text).splitlines() if line.strip()] == [
        "**Automated review**",
        "Fine.",
        f"**Maintainers:** [✅ LGTM & merge]({merge})",
    ]
    # The markers stay: the spend cap and the carry-over read them back.
    assert "<!-- ofd-ai-review:spent=0.02 -->" in text
    assert f"<!-- ofd-ai-review:sha={'a' * 40} -->" in text
    assert text.rstrip().splitlines()[-1] == f"**Maintainers:** [✅ LGTM & merge]({merge})"


def test_a_failed_ai_review_says_so_and_leaves_the_reason_to_the_run():
    from ofd.review.render import job_summary

    result = {
        "pr": 1,
        "head_sha": "a" * 40,
        "findings": [],
        "model": {"error": "this PR has used its $6.00 review budget"},
    }
    text = summary(result)
    assert "_The AI review didn't complete._" in text
    assert "budget" not in text
    assert "**AI review didn't complete:** this PR has used its $6.00 review budget" in (
        job_summary(result)
    )


def test_an_old_ai_section_loses_its_cost_and_tags_when_kept():
    """Sections posted before the comment was trimmed still carry the backend bits."""
    old = "\n".join(
        [
            "<!-- ofd-ai-review:ai -->",
            f"<!-- ofd-ai-review:sha={'a' * 40} -->",
            "_AI review of `bbbbbbb`, carried over: the new commits only apply its suggestions._",
            "",
            "Adds a colour.",
            "",
            "- 🟡 `p` `/x`: Typo. _(unverified: not a value this PR changes)_",
            "- 🔵 `p` `/y`: Hm. _(AI opinion)_",
            "- 🔴 `p` `/z`: Wrong. · [source](https://x.example/tds.pdf) "
            "**(verified on the brand's site)**",
            "- ⚪ Couldn't read, check by hand: <https://x.example> (HTTP 403)",
            "- 💬 2 comments on the diff",
            "",
            "<sub>claude-haiku-5-5 · $0.02</sub>",
            "<!-- /ofd-ai-review:ai -->",
        ]
    )
    text = visible(
        summary({"head_sha": "c" * 40, "findings": [], "model": None}, extract_ai_section(old))
    )
    assert "Adds a colour." in text
    assert "Typo.\n" in text and "Hm.\n" in text and "💬 2 comments on the diff" in text
    assert "Wrong. · [source](https://x.example/tds.pdf)\n" in text
    for gone in ("$", "claude", "carried over", "unverified", "opinion", "Couldn't", "bbbbbbb"):
        assert gone not in text


def test_flip_flops_show_the_values_not_commits_or_authors():
    flip = FlipFlop(
        "data/esun_3d/PLA/pla_hs/filament.json",
        "/density",
        "revert",
        1.24,
        [
            Change(1.24, "Alice", "d64127a" + "0" * 33, ""),
            Change(1.21, "Bob", "bb505ce" + "0" * 33, ""),
        ],
    )
    result = {"head_sha": "a" * 40, "findings": [], "flipflops": [flip.to_dict()]}
    text = summary(json.loads(json.dumps(result)))
    assert (
        "- 🔁 `data/esun_3d/PLA/pla_hs/filament.json`: `/density` has been changed back and "
        "forth before (`1.24` → `1.21` → `1.24`). Please add the source for this value to the "
        "PR description."
    ) in text
    assert "Alice" not in text and "d64127a" not in text


TDS = "https://acme.example/tds.pdf"
DENSITY = {
    "path": f"{PLA}/basic/filament.json",
    "pointer": "/density",
    "value": 1.21,
    "source_url": TDS,
    "confidence": "high",
    "note": "TDS physical properties table.",
}


def test_a_suggestion_shows_each_value_and_its_source_only():
    from ofd.review.render import suggestion_body

    body = suggestion_body(Suggestion(DENSITY["path"], 6, 6, ['  "density": 1.21,'], [DENSITY]))
    assert body == "\n".join(
        [
            "Suggested from the source:",
            f"- `/density` = `1.21` ([source]({TDS}))",
            "",
            "```suggestion",
            '  "density": 1.21,',
            "```",
        ]
    )


def test_data_outside_the_diff_shows_each_value_and_its_source_only():
    text = summary(
        {
            "head_sha": "a" * 40,
            "findings": [],
            "model": {"summary": "", "findings": []},
            "manual": [[DENSITY, "outside the lines this PR changed"]],
        }
    )
    assert "<summary>Data found outside the diff (add by hand)</summary>" in text
    assert f"`{DENSITY['path']}`:\n- `/density` = `1.21` ([source]({TDS}))\n" in text
    assert "high" not in text and "outside the lines" not in text and "TDS physical" not in text


NEBULA_TDS = "https://example.com/nebula 607 (TDS).pdf"


def nebula_finding(path, **extra):
    return {
        "path": path,
        "pointer": "/min_bed_temperature",
        "severity": "warning",
        "message": "The TDS gives a 60-80 °C bed, not 0-50.",
        "evidence": {"source_url": NEBULA_TDS, "quote": "Bed 60-80 °C", "value": 60},
        **extra,
    }


def test_a_findings_source_is_linked_inline_and_in_the_summary(repo):
    """#940: the Nebula finding had evidence, but the comment showed no link."""
    changes = _added_filament(repo, filament(min_bed_temperature=0))
    path = f"{PLA}/basic/filament.json"
    comments, _ = inline_comments({"findings": [nebula_finding(path)]}, None, changes)
    link = "[source](https://example.com/nebula%20607%20%28TDS%29.pdf)"
    # Just the finding and its source: no "verified"/"unverified"/"AI opinion" tags.
    assert comments[0]["body"].endswith(f"not 0-50. · {link}")

    text = summary(
        {
            "pr": 1,
            "head_sha": "a" * 40,
            "findings": [],
            "model": {"model": "m", "cost_usd": 0, "summary": "", "findings": [{}]},
            "not_placed": [nebula_finding("data/elsewhere.json")],
        }
    )
    assert f"not 0-50. · {link}\n" in text


def test_only_safe_http_links_are_rendered():
    from ofd.review.render import md_link, safe_url

    assert safe_url("javascript:alert(1)") is None
    assert safe_url("https://evil.example@brand.example/x") is None
    assert safe_url("https://x.example/a) [click](https://evil") == (
        "https://x.example/a%29%20%5Bclick%5D%28https://evil"
    )
    assert safe_url("https://x.example/@user") == "https://x.example/%40user"
    # A trailing backslash would escape the link's closing parenthesis.
    assert safe_url("https://x.example/a\\") == "https://x.example/a%5C"
    assert safe_url("https://x\\y.example/") is None
    # Non-ASCII whitespace is percent-encoded as UTF-8, as browsers decode it.
    assert safe_url("https://x.example/a\u3000b") == "https://x.example/a%E3%80%80b"
    assert safe_url("https://x.example/a\u00a0b") == "https://x.example/a%C2%A0b"
    assert md_link("PLA [Silk]", "https://x.example/tds.pdf") == (
        "[PLA \\[Silk\\]](https://x.example/tds.pdf)"
    )
    assert md_link("x", "ftp://x.example/") == ""


def test_a_datasheet_finding_on_a_colour_links_its_filaments_tds(repo):
    """The parent filament.json isn't in the PR, so it is read from the head tree."""
    from ofd.review.triage import filter_findings

    tds = "https://acme.example/pla-basic-tds.pdf"
    repo.write(f"{PLA}/basic/filament.json", filament(data_sheet_url=tds))
    base = repo.commit()
    variant = f"{PLA}/basic/black/variant.json"
    repo.write(variant, {"id": "black", "name": "Black", "color_hex": "#000000"})
    head = repo.commit()
    changes, _ = changed_files(repo.path, base, head)
    note = {"path": variant, "severity": "note", "message": "The datasheet calls it Jet Black."}
    kept, dropped = filter_findings([note], changes, TreeReader(repo.path, head))
    assert dropped == []
    assert kept[0]["message"] == (
        f"The datasheet calls it Jet Black. ([filament's datasheet]({tds}))"
    )


def test_model_findings_go_inline_only_on_diff_lines(repo):
    changes = _added_filament(
        repo, {"id": "basic", "name": "Basic", "density": 1.24, "diameter_tolerance": 0.02}
    )
    review_out = {
        "findings": [
            {
                "path": f"{PLA}/basic/filament.json",
                "pointer": "/name",
                "severity": "warning",
                "message": "Typo",
            },
            {"path": "data/elsewhere.json", "severity": "note", "message": "Elsewhere"},
        ]
    }
    comments, not_placed = inline_comments(review_out, None, changes)
    assert [(c["path"], c["line"]) for c in comments] == [(f"{PLA}/basic/filament.json", 3)]
    assert [f["message"] for f in not_placed] == ["Elsewhere"]


def test_footer_links_the_merge_page_and_the_editor_only_with_something_to_fix():
    finding = {"level": "error", "path": "data/x/brand.json", "message": "Typo"}
    links = {
        "merge_url": "https://editor.example/review/merge/7",
        "editor_url": "https://editor.example/submissions/7",
    }
    text = summary({"pr": 7, "head_sha": "a" * 40, "findings": [finding]}, **links)
    assert "[✅ LGTM & merge](https://editor.example/review/merge/7)" in text
    assert "[✏️ Fix in the web editor](https://editor.example/submissions/7)" in text
    clean = summary({"pr": 7, "head_sha": "a" * 40, "findings": []}, **links)
    assert "Fix in the web editor" not in clean
    assert "LGTM & merge" in clean
    assert "Fix in the web editor" not in summary({"pr": 7, "head_sha": "a" * 40, "findings": []})


def _with_automerge(mode="on", failing=()):
    items = [{"id": "E1", "ok": True, "detail": "auto-merge is on"}]
    items += [{"id": i, "ok": False, "detail": d} for i, d in failing]
    return {
        "pr": 7,
        "head_sha": "a" * 40,
        "findings": [],
        "has_data": True,
        "automerge": {"mode": mode, "items": items},
    }


def test_the_auto_merge_line_says_it_can_merge_when_nothing_holds_it():
    text = summary(_with_automerge(), merge_url="https://x/review/merge/7")
    assert "🤖 **Auto-merge:** can merge on its own at 22:00 Copenhagen time" in text
    # Above the maintainer link, which stays the last line.
    assert text.index("Auto-merge:") < text.index("LGTM & merge")


def test_the_auto_merge_line_names_what_holds_it():
    text = summary(_with_automerge(failing=[("E10", "1 changed value(s) unproven")]))
    assert "🤖 **Auto-merge:** needs a maintainer: E10 1 changed value(s) unproven." in text


def test_the_auto_merge_line_outside_on_mode_and_without_data():
    assert "a maintainer merges this" in summary(_with_automerge(mode="shadow"))
    assert "Auto-merge:" not in summary({**_with_automerge(), "has_data": False})
    assert "Auto-merge:" not in summary({**_with_automerge(), "automerge": None})
