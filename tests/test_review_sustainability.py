"""Tests for the sustainability gate (ofd/review/sustainability.py).

The gate must fail closed: these pin every way a sustainability change can get past
review, so a regression shows up here before it shows up in consumer marketing.
"""

import pytest
from test_review import PLA, Repo, filament

from ofd.enrich.verify import Page, normalize
from ofd.review.gitdata import TreeReader, changed_files
from ofd.review.render import job_summary, summary
from ofd.review.sustainability import (
    Entry,
    brand_site_name,
    brand_site_names,
    check_quote,
    context_section,
    find_touches,
    gate,
    verify_all,
    verify_sourced,
)

URL = "https://blog.acme3d.com/recycled-pla"
PAGE = (
    "Acme rPLA is made from 100 % of recycled Acme PLA materials collected from our own "
    "factory floor. The results show 5.85 kg of CO2 with 1kg of pure Acme PETG, a study "
    "done in SimaPro 9.3.0.2."
)


class FakeFetcher:
    def __init__(self, pages=None, fail=()):
        self.pages = pages or {URL: PAGE}
        self.fail = set(fail)

    def get(self, url):
        if url in self.fail or url not in self.pages:
            return Page(url, False, error="HTTP 403")
        return Page(url, True, normalize(self.pages[url]))


def recycled(**extra):
    return {
        "pct": 100,
        "type": "post_industrial",
        "evidence": "supplier_declaration",
        "source_type": "primary",
        "source_url": URL,
        "source_quote": "made from 100 % of recycled Acme PLA materials",
        "retrieved": "2026-10-21",
        **extra,
    }


def footprint(**extra):
    return {
        "value_kg_co2e": 5.85,
        "declared_unit": "per_kg_filament",
        "boundary": "filament_cradle_to_gate",
        "packaging_included": "unknown",
        "biogenic_carbon": "unknown",
        "recycled_allocation": "not_applicable",
        "method": "lca",
        "verification": "none",
        "publicly_available": True,
        "source_type": "primary",
        "source_url": URL,
        "source_quote": "The results show 5.85 kg of CO2 with 1kg of pure Acme PETG",
        "retrieved": "2026-10-21",
        **extra,
    }


def errors_for(section, data, fetcher=None):
    return verify_sourced(section, data, fetcher or FakeFetcher(), "acme3d")


# --- verification of one entry ---------------------------------------------------


def test_a_correct_entry_passes():
    assert errors_for("recycled_content", recycled()) == ([], [])
    errors, _ = errors_for("carbon_footprints", footprint(tool="SimaPro 9.3.0.2"))
    assert errors == []


def test_quote_must_be_on_the_page():
    errors, _ = errors_for(
        "recycled_content", recycled(source_quote="made from 100 % recycled materials")
    )
    assert any("not found on the source page" in e for e in errors)


def test_number_must_be_in_the_quote():
    errors, _ = errors_for("recycled_content", recycled(pct=90))
    assert any("90 is not in source_quote" in e for e in errors)


def test_ellipsis_cannot_splice_a_number_out_of_context():
    """'100 % … materials' would show the number without what it is about."""
    errors, _ = errors_for(
        "recycled_content", recycled(source_quote="100 %… recycled Acme PLA materials")
    )
    assert errors


def test_unreachable_source_fails_closed():
    errors, _ = errors_for("recycled_content", recycled(), FakeFetcher(fail={URL}))
    assert any("could not verify" in e for e in errors)


def test_offset_wording_is_never_stored():
    errors, _ = errors_for("recycled_content", recycled(notes="Offset to carbon neutral"))
    assert any("must never be stored" in e for e in errors)


def test_invented_details_are_errors():
    errors, _ = errors_for("carbon_footprints", footprint(standard="ISO 14067", verifier="TÜV"))
    assert sum("is not on the source page" in e for e in errors) == 2


def test_iso_evidence_needs_the_standard_on_the_page():
    errors, _ = errors_for("recycled_content", recycled(evidence="iso_14021"))
    assert any("14021" in e for e in errors)


def test_qualified_percentage_must_not_be_exact():
    page = {URL: "Our spools contain up to 89 % recycled material from partners."}
    data = recycled(pct=89, source_quote="contain up to 89 % recycled material")
    errors, _ = errors_for("recycled_content", data, FakeFetcher(page))
    assert any("pct_qualifier" in e for e in errors)
    errors, _ = errors_for(
        "recycled_content", {**data, "pct_qualifier": "up_to"}, FakeFetcher(page)
    )
    assert errors == []


def test_primary_source_off_the_brand_site_warns():
    other = "https://www.retailer.com/acme"
    data = recycled(source_url=other)
    errors, warnings = errors_for("recycled_content", data, FakeFetcher({other: PAGE}))
    assert errors == []
    assert any("not on the brand's own site" in w for w in warnings)


def test_brand_site_without_a_scheme_or_on_a_marketplace():
    assert brand_site_name("bambulab.com") == "bambulab"
    assert brand_site_name("https://www.mosaicmfg.com") == "mosaicmfg"
    # A marketplace page as "website" must not make every listing there first-party.
    assert brand_site_name("https://www.amazon.com/stores/XZN/page/1") is None
    assert brand_site_name("https://www.microcenter.com/search/search_results.aspx") is None
    assert brand_site_name("") is None


def test_quote_too_short_around_the_number():
    page = Page(URL, True, normalize("blah 100 % blah"))
    assert any("too short" in e for e in check_quote("100 %", [100], page))


# --- what a PR touches -----------------------------------------------------------


@pytest.fixture
def repo(tmp_path):
    return Repo(tmp_path)


def touches(repo, base, head, extra_paths=()):
    changes, _ = changed_files(repo.path, base, head)
    paths = [c.path for c in changes] + list(extra_paths)
    touch = find_touches(changes, paths)
    verify_all(touch, TreeReader(repo.path, head), FakeFetcher())
    return touch


def ok_model(touch):
    return {
        "sustainability": {
            "verdict": "ok",
            "summary": "",
            "checked": [
                {"path": e.path, "pointer": e.pointer, "verdict": "ok", "note": ""}
                for e in touch.entries
            ],
        }
    }


def test_untouched_pr_passes_without_a_model(repo):
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=200))
    touch = touches(repo, base, repo.commit())
    assert not touch.any
    assert gate(touch, None)["state"] == "success"


def test_new_entry_needs_the_model_even_when_sources_check_out(repo):
    repo.write(
        "data/acme/brand.json", {"id": "acme", "name": "Acme", "website": "https://acme3d.com"}
    )
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(
        f"{PLA}/basic/filament.json", filament(sustainability={"recycled_content": recycled()})
    )
    touch = touches(repo, base, repo.commit())
    assert [e.pointer for e in touch.entries] == ["/sustainability/recycled_content"]
    assert touch.entries[0].errors == []

    assert gate(touch, None)["state"] == "failure"
    assert gate(touch, {"error": "budget"})["state"] == "failure"
    assert gate(touch, {"sustainability": None})["state"] == "failure"
    assert gate(touch, ok_model(touch))["state"] == "success"


def test_model_problem_verdict_fails(repo):
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(
        f"{PLA}/basic/filament.json", filament(sustainability={"recycled_content": recycled()})
    )
    touch = touches(repo, base, repo.commit())
    model = ok_model(touch)
    model["sustainability"]["checked"][0]["verdict"] = "problem"
    assert gate(touch, model)["state"] == "failure"


def test_failed_source_check_fails_even_with_a_happy_model(repo):
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    bad = recycled(pct=95, source_quote="made from 95 % of recycled Acme PLA materials")
    repo.write(f"{PLA}/basic/filament.json", filament(sustainability={"recycled_content": bad}))
    touch = touches(repo, base, repo.commit())
    assert gate(touch, ok_model(touch))["state"] == "failure"


def test_override_passes_but_keeps_the_failures(repo):
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(
        f"{PLA}/basic/filament.json", filament(sustainability={"recycled_content": recycled()})
    )
    touch = touches(repo, base, repo.commit())
    result = gate(touch, None, override="@maintainer")
    assert result["state"] == "success"
    assert result["failures"]


def test_removed_entry_fails(repo):
    repo.write(
        f"{PLA}/basic/filament.json", filament(sustainability={"recycled_content": recycled()})
    )
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament())
    touch = touches(repo, base, repo.commit())
    assert [e.status for e in touch.removed] == ["removed"]
    assert gate(touch, ok_model(touch))["state"] == "failure"


def test_unchanged_entries_are_not_rechecked(repo):
    repo.write(
        f"{PLA}/basic/filament.json", filament(sustainability={"recycled_content": recycled()})
    )
    base = repo.commit()
    repo.write(
        f"{PLA}/basic/filament.json",
        filament(min_print_temperature=200, sustainability={"recycled_content": recycled()}),
    )
    assert not touches(repo, base, repo.commit()).any


def test_container_details_and_footprint_arrays_are_found(repo):
    path = f"{PLA}/basic/black/sizes.json"
    repo.write(path, [{"filament_weight": 1000, "diameter": 1.75}])
    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    details = {
        "recycled_pct": 100,
        **{k: v for k, v in recycled().items() if k.startswith("source") or k == "retrieved"},
    }
    repo.write(path, [{"filament_weight": 1000, "diameter": 1.75, "container_details": details}])
    repo.write(
        f"{PLA}/basic/filament.json", filament(sustainability={"carbon_footprints": [footprint()]})
    )
    touch = touches(repo, base, repo.commit())
    assert sorted(e.pointer for e in touch.entries) == [
        "/0/container_details",
        "/sustainability/carbon_footprints/0",
    ]


def test_trait_and_rule_changes_count_as_touching(repo):
    path = f"{PLA}/basic/black/variant.json"
    repo.write(path, {"id": "black", "name": "Black", "color_hex": "#000000"})
    base = repo.commit()
    repo.write(
        path, {"id": "black", "name": "Black", "color_hex": "#000000", "traits": {"recycled": True}}
    )
    touch = touches(repo, base, repo.commit(), ["schemas/sustainability_schema.json"])
    assert touch.traits and touch.rule_paths
    # A rule change always needs a maintainer, whatever the model says.
    assert gate(touch, ok_model(touch))["state"] == "failure"


def test_summary_shows_the_gate(repo):
    entry = Entry(
        f"{PLA}/basic/filament.json",
        "/sustainability/recycled_content",
        "recycled_content",
        recycled(),
    )
    entry.errors.append("quote text not found on the source page")
    result = {
        "head_sha": "abc1234",
        "sustainability": {
            "touched": True,
            "entries": [entry.to_dict()],
            "removed": [],
            "traits": [],
            "rule_paths": [],
            "gate": {
                "state": "failure",
                "description": "1 problem",
                "failures": [f"`{entry.path}` `{entry.pointer}`: {entry.errors[0]}"],
            },
        },
    }
    text = summary(result)
    (line,) = [ln for ln in text.splitlines() if "🌱" in ln]
    assert "1 problem:" in line and "`Sustainability sources`" in line
    assert "docs/automated-review.md#sustainability-data" in line
    # The problems themselves are in the run's job summary, where the status links.
    assert "quote text not found" not in text
    assert "quote text not found" in job_summary({**result, "pr": 1})


def test_a_passing_or_overridden_gate_says_nothing():
    for gate_ in (
        {"state": "success", "description": "1 sustainability entry verified", "failures": []},
        {"state": "success", "description": "1 problem(s) overridden by @x", "failures": ["f"]},
    ):
        result = {"head_sha": "a" * 40, "sustainability": {"touched": True, "gate": gate_}}
        assert "🌱" not in summary(result)


def test_reviewer_never_suggests_sustainability_values(repo):
    from ofd.review.suggest import build_suggestions

    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=200))
    changes, _ = changed_files(repo.path, base, repo.commit())
    path = f"{PLA}/basic/filament.json"
    outcome = build_suggestions(
        [
            {
                "path": path,
                "pointer": "/sustainability",
                "value": {},
                "source_url": URL,
                "confidence": "high",
            },
        ],
        changes,
    )
    assert outcome.suggestions == []
    assert outcome.rejected[0][1] == "sustainability data is never suggested"


# --- mechanical values ---------------------------------------------------------------

SHEET_URL = "https://acme3d.com/tds/pla.pdf"
SHEET = (
    "Acme PLA technical data sheet. Tensile modulus (X-Y) ISO 527 2,350 ± 120 MPa. "
    "Tensile strength (X-Y) ASTM D638 7,250 psi. Elongation at break (Z) 2.6 %."
)


def mech(**extra):
    return {
        "property": "tensile_modulus",
        "direction": "XY",
        "value": 2350,
        "plus_minus": 120,
        "unit": "MPa",
        "standard": "ISO 527",
        "source_type": "primary",
        "source_url": SHEET_URL,
        "source_quote": "Tensile modulus (X-Y) ISO 527 2,350 ± 120 MPa",
        "retrieved": "2026-11-08",
        **extra,
    }


def mech_touches(repo, before, after):
    repo.write(f"{PLA}/basic/filament.json", filament(**before))
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(**after))
    changes, _ = changed_files(repo.path, base, repo.commit())
    touch = find_touches(changes, [c.path for c in changes])
    verify_all(touch, TreeReader(repo.path, "HEAD"), FakeFetcher({SHEET_URL: SHEET}))
    return touch


def test_mechanical_entries_are_checked_but_never_gate(repo):
    touch = mech_touches(repo, {}, {"mechanical": [mech()]})
    assert [(e.pointer, e.section) for e in touch.entries] == [("/mechanical/0", "mechanical")]
    assert touch.entries[0].errors == []
    # Checked against the sheet and by the model, but not sustainability data: the
    # status stays green and auto-merge isn't held back (E15).
    assert touch.mechanical and not touch.data and not touch.any
    unchecked = gate(touch, None)
    assert unchecked["state"] == "success" and unchecked["failures"] == []
    assert unchecked["notes"] == ["the AI review did not run, so no mechanical value was confirmed"]
    assert "1 mechanical note" in unchecked["description"]
    checked = gate(touch, ok_model(touch))
    assert checked["state"] == "success" and checked["notes"] == []
    assert context_section(touch)  # the model still gets every mechanical entry


def test_mechanical_value_not_on_the_sheet_is_a_note(repo):
    wrong = mech(value=2530, source_quote="Tensile modulus (X-Y) ISO 527 2,530 ± 120 MPa")
    touch = mech_touches(repo, {}, {"mechanical": [wrong]})
    assert any("not found" in e for e in touch.entries[0].errors)
    result = gate(touch, ok_model(touch))
    assert result["state"] == "success" and result["failures"] == []
    assert any("not found" in n for n in result["notes"])


def test_mechanical_problems_never_fail_alongside_sustainability_data(repo):
    wrong = mech(value=2530, source_quote="Tensile modulus (X-Y) ISO 527 2,530 ± 120 MPa")
    touch = mech_touches(repo, {}, {"mechanical": [wrong]})
    touch.entries.append(
        Entry(
            f"{PLA}/basic/filament.json",
            "/sustainability/x",
            "recycled_content",
            {},
            errors=["source_quote is missing"],
        )
    )
    result = gate(touch, ok_model(touch))
    # Only the sustainability entry's own problems count.
    assert result["state"] == "failure"
    assert not any("/mechanical/" in f for f in result["failures"])
    assert any("/mechanical/" in n for n in result["notes"])


def test_a_failing_overall_verdict_caused_by_mechanical_data_is_a_note(repo):
    wrong = mech(value=2530, source_quote="Tensile modulus (X-Y) ISO 527 2,530 ± 120 MPa")
    touch = mech_touches(repo, {}, {"mechanical": [wrong]})
    touch.entries.append(
        Entry(f"{PLA}/basic/filament.json", "/sustainability/x", "recycled_content", {})
    )
    model = ok_model(touch)
    model["sustainability"]["verdict"] = "problems"
    model["sustainability"]["summary"] = "the tensile modulus is not on the sheet"
    for c in model["sustainability"]["checked"]:
        if c["pointer"].startswith("/mechanical/"):
            c["verdict"] = "problem"
    result = gate(touch, model)
    assert result["state"] == "success", result["failures"]
    assert any("/mechanical/0" in n for n in result["notes"])
    # A trait change has no verdict of its own: then the overall verdict still counts.
    touch.traits.append("`x/variant.json`: `recycled` None → True")
    assert gate(touch, model)["state"] == "failure"


def test_removing_mechanical_values_without_a_model_pass_leaves_no_note(repo):
    touch = mech_touches(repo, {"mechanical": [mech()]}, {})
    assert gate(touch, None)["notes"] == []


def test_mechanical_entries_get_their_own_prompt_section(repo):
    touch = mech_touches(repo, {}, {"mechanical": [mech()]})
    section = context_section(touch)
    assert "## Mechanical data" in section and "/mechanical/0" in section
    assert "## Sustainability data" not in section
    touch.entries.append(
        Entry(f"{PLA}/basic/filament.json", "/sustainability/x", "recycled_content", {})
    )
    section = context_section(touch)
    sus, mechanical = section.split("## Mechanical data")
    assert "/sustainability/x" in sus and "/mechanical/0" not in sus
    assert "/mechanical/0" in mechanical


def test_mechanical_notes_show_in_the_pr_comment():
    from ofd.review.render import sustainability_section

    result = {
        "sustainability": {
            "touched": False,
            "gate": {"state": "success", "failures": [], "notes": ["`f` `/mechanical/0`: wrong"]},
        }
    }
    assert sustainability_section(result) == ["- 🟡 Mechanical data: `f` `/mechanical/0`: wrong"]


def test_mechanical_thousands_only_group_in_their_units(repo):
    psi = mech(
        property="tensile_strength",
        value=7250,
        plus_minus=None,
        unit="psi",
        standard="ASTM D638",
        source_quote="Tensile strength (X-Y) ASTM D638 7,250 psi",
    )
    touch = mech_touches(repo, {}, {"mechanical": [psi]})
    assert touch.entries[0].errors == []

    # In GPa a comma is a decimal comma: "2,350" is 2.35, never 2350.
    gpa = mech(unit="GPa", plus_minus=None, source_quote="Tensile modulus (X-Y) ISO 527 2,350")
    touch = mech_touches(repo, {}, {"mechanical": [gpa]})
    assert any("2350 is not in source_quote" in e for e in touch.entries[0].errors)


def test_removed_mechanical_value_leaves_the_gate_green(repo):
    # Removals are judged like any other data: auto-merge's E7/E9 send them to a maintainer.
    touch = mech_touches(repo, {"mechanical": [mech()]}, {})
    assert [e.pointer for e in touch.removed] == ["/mechanical/0"]
    result = gate(touch, ok_model(touch))
    assert result["state"] == "success" and result["failures"] == []


def test_mechanical_schema_is_a_rule_file():
    touch = find_touches([], ["schemas/mechanical_schema.json"])
    assert touch.rule_paths == ["schemas/mechanical_schema.json"]


def test_reviewer_never_suggests_mechanical_values(repo):
    from ofd.review.suggest import build_suggestions

    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=200))
    changes, _ = changed_files(repo.path, base, repo.commit())
    outcome = build_suggestions(
        [
            {
                "path": f"{PLA}/basic/filament.json",
                "pointer": "/mechanical/0/value",
                "value": 2350,
                "source_url": SHEET_URL,
                "confidence": "high",
            },
        ],
        changes,
    )
    assert outcome.suggestions == []
    assert outcome.rejected[0][1] == "mechanical data is never suggested"


def test_mechanical_findings_are_never_dropped_and_are_notes():
    from ofd.review.sustainability import is_sourced_pointer, model_problems
    from ofd.review.triage import drop_reason

    finding = {
        "pointer": "/mechanical/0/value",
        "severity": "error",
        "message": "please check the value on the sheet",
        "path": f"{PLA}/basic/filament.json",
    }
    assert is_sourced_pointer("/mechanical/0/value")
    assert not is_sourced_pointer("/max_print_temperature")
    assert drop_reason(finding, None) is None
    touch = find_touches([], [])
    touch.entries.append(Entry(finding["path"], "/mechanical/0", "mechanical", mech()))
    model = ok_model(touch)
    model["findings"] = [finding]
    assert model_problems(touch, model) == []
    assert any("/mechanical/0/value" in p for p in model_problems(touch, model, mechanical=True))
    assert any("/mechanical/0/value" in n for n in gate(touch, model)["notes"])


# --- a new push always wins ------------------------------------------------------


class FakeGitHub:
    """Stands in for ofd.review.github; records every write."""

    def __init__(self, head):
        self.head = head
        self.writes = []

    def pull_request(self, repo, number):
        return {"head": {"sha": self.head}, "labels": []}

    def set_status(self, *args, **kwargs):
        self.writes.append(("status", args))

    def upsert_comment(self, *args):
        self.writes.append(("comment", args))

    def create_review(self, *args):
        self.writes.append(("review", args))

    def find_marker_comment(self, *args):
        return None

    def api_list(self, path):
        return []

    from ofd.review.github import GitHubError


def _result(head):
    return {
        "pr": 1,
        "head_sha": head,
        "has_data": True,
        "labels": [],
        "findings": [],
        "flipflops": [],
        "model": None,
        "comments": [],
        "sustainability": {
            "touched": False,
            "entries": [],
            "removed": [],
            "traits": [],
            "rule_paths": [],
            "log_changed": False,
        },
    }


def test_superseded_review_posts_nothing(monkeypatch):
    from ofd.review import run

    fake = FakeGitHub(head="b" * 40)
    monkeypatch.setattr(run, "github", fake)
    assert run.post("o/r", _result("a" * 40)) == 0
    assert fake.writes == []

    flagged = {**_result("b" * 40), "superseded": True}
    assert run.post("o/r", flagged) == 0
    assert fake.writes == []


def test_current_review_posts_status_and_comment(monkeypatch):
    from ofd.review import run

    fake = FakeGitHub(head="a" * 40)
    monkeypatch.setattr(run, "github", fake)
    assert run.post("o/r", _result("a" * 40)) == 0
    assert [kind for kind, _ in fake.writes] == ["status", "comment"]


def test_head_change_before_the_model_pass_skips_it(monkeypatch, repo):
    from ofd.review import run

    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=200))
    head = repo.commit()

    calls = []
    monkeypatch.setattr(run, "fetch_pr", lambda *a: (base, head, base))
    monkeypatch.setattr(run, "github", FakeGitHub(head="f" * 40))
    monkeypatch.setattr(run, "_model_pass", lambda *a, **k: calls.append(a))
    result = run.review(repo.path, "o/r", 1, ai="always")
    assert calls == []
    assert result["superseded"] is True


@pytest.mark.parametrize(("carried", "model_runs"), [(True, False), (False, True)])
def test_a_reopen_reuses_the_review_of_the_same_commit(monkeypatch, repo, carried, model_runs):
    """#820 paid for a second pass on a plain reopen; with nothing to reuse (E13: a
    label change used to leave no AI review at all), the model runs as usual."""
    from ofd.review import run

    repo.write(f"{PLA}/basic/filament.json", filament())
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=200))
    head = repo.commit()

    calls = []
    monkeypatch.setattr(run, "fetch_pr", lambda *a: (base, head, base))
    monkeypatch.setattr(run, "github", FakeGitHub(head=head))
    monkeypatch.setattr(run, "previous_spend", lambda *a: 0.0)
    monkeypatch.setattr(run, "_carry", lambda *a: carried)
    monkeypatch.setattr(run, "_model_pass", lambda *a, **k: calls.append(a))
    run.review(repo.path, "o/r", 1, ai="always", carry_from=head)
    assert bool(calls) is model_runs


# --- proof mode ---------------------------------------------------------------------


def _proof_result():
    path = f"{PLA}/basic/filament.json"
    leaves = [
        {
            "path": path,
            "pointer": "/min_print_temperature",
            "op": "modify",
            "before": 190,
            "after": 200,
            "kind": "filament",
            "file_status": "M",
        },
        {
            "path": path,
            "pointer": "/max_print_temperature",
            "op": "modify",
            "before": 230,
            "after": 240,
            "kind": "filament",
            "file_status": "M",
        },
        {
            "path": path,
            "pointer": "/density",
            "op": "modify",
            "before": 1.24,
            "after": 1.25,
            "kind": "filament",
            "file_status": "M",
        },
    ]
    proofs = {
        f"{path}#/min_print_temperature": {"ok": True, "reason": "", "proof": {"source_url": URL}},
        f"{path}#/max_print_temperature": {
            "ok": False,
            "reason": "quote not on the page",
            "proof": None,
        },
    }
    return {**_result("a" * 40), "repo": "o/r", "leaves": leaves, "proofs": proofs}


def test_proofs_are_in_the_job_summary_not_the_comment():
    result = _proof_result()
    text = job_summary(result)
    assert "**Changed values:** 1 of 2 proven" in text
    assert "| ✅ | [brand page](" in text
    assert "quote not on the page" in text
    assert "proven" not in summary(result)


def test_only_script_verified_contradictions_become_fixes(monkeypatch, repo):
    from ofd.automerge.proof import diff_leaves
    from ofd.review import run

    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=190))
    base = repo.commit()
    repo.write(f"{PLA}/basic/filament.json", filament(min_print_temperature=200))
    head = repo.commit()
    changes, _ = changed_files(repo.path, base, head)
    leaves = [leaf for c in changes for leaf in diff_leaves(c)]

    monkeypatch.setattr(run, "verify_proofs", lambda *a: {"k": {"ok": False}})
    monkeypatch.setattr(
        run,
        "verify_finding",
        lambda finding, *a: {
            "verdict": "verified" if finding["evidence"]["value"] == 210 else "unverified",
            "reason": "",
        },
    )
    path = f"{PLA}/basic/filament.json"
    ai = {
        "proofs": [],
        "findings": [
            {
                "path": path,
                "pointer": "/min_print_temperature",
                "severity": "error",
                "message": "m",
                "evidence": {"source_url": URL, "quote": "q", "value": 210},
            },
            {
                "path": path,
                "pointer": "/min_print_temperature",
                "severity": "error",
                "message": "m",
                "evidence": {"source_url": URL, "quote": "q", "value": 999},
            },
            {"path": path, "pointer": "/name", "severity": "note", "message": "opinion"},
        ],
    }
    result = {"finding_verdicts": []}
    fixes = run._check_model_claims(
        result, ai, changes, leaves, object(), TreeReader(repo.path, base), repo.path
    )
    assert [f["value"] for f in fixes] == [210]
    assert [v["verdict"] for v in result["finding_verdicts"]] == ["verified", "unverified"]
    assert result["proofs"] == {"k": {"ok": False}}


# --- rule files on a code-only PR (#833) ---------------------------------------------


def test_a_rule_change_alone_needs_no_model_pass():
    from ofd.review.sustainability import Touch, model_problems

    touch = Touch(rule_paths=[".github/workflows/ai_review.yaml"])
    assert touch.any and not touch.data
    assert model_problems(touch, None) == []
    assert gate(touch, None)["state"] == "failure"  # still needs a maintainer's eyes


def _rule_only_result(**sus):
    return {
        "pr": 833,
        "labels": [],
        "sustainability": {
            "rule_paths": [".github/workflows/ai_review.yaml"],
            "entries": [],
            "removed": [],
            "traits": [],
            "log_changed": False,
            "touched": True,
            **sus,
        },
    }


def test_a_rule_change_written_only_by_maintainers_passes_the_gate(monkeypatch):
    from ofd.review import github, run

    commits = [{"author": {"login": "coffandro"}}]
    monkeypatch.setattr(github, "api_list", lambda path: commits)
    monkeypatch.setattr(github, "can_write", lambda repo, login: login == "coffandro")
    assert run.resolve_override("o/r", _rule_only_result(), False).startswith("@coffandro")
    # Sustainability data, or the source log, in the same PR still needs the label.
    data = _rule_only_result(traits=["`x`: `recycled` None → True"])
    assert run.resolve_override("o/r", data, False) is None
    assert run.resolve_override("o/r", _rule_only_result(log_changed=True), False) is None
    # A commit by anyone else, or by an account GitHub can't name, fails it again.
    # Mechanical values never gate the PR, so they don't stop the override either.
    mechanical = {"section": "mechanical", "path": "f", "pointer": "/mechanical/0"}
    assert run.resolve_override("o/r", _rule_only_result(entries=[mechanical]), False)
    commits.append({"author": {"login": "stranger"}})
    assert run.resolve_override("o/r", _rule_only_result(), False) is None
    commits[-1] = {"author": None}
    assert run.resolve_override("o/r", _rule_only_result(), False) is None


def test_a_dropped_label_still_lets_maintainers_rule_change_pass(monkeypatch):
    from ofd.review import github, run

    monkeypatch.setattr(github, "api_list", lambda path: [{"author": {"login": "coffandro"}}])
    monkeypatch.setattr(github, "can_write", lambda repo, login: True)
    monkeypatch.setattr(github, "remove_label", lambda *a: None)
    result = {**_rule_only_result(), "labels": ["sustainability-verified"]}
    assert run.resolve_override("o/r", result, True).startswith("@coffandro")


def test_a_source_log_change_still_needs_the_model():
    from ofd.review.sustainability import Touch, model_problems

    touch = Touch(log_changed=True)
    assert touch.data
    assert model_problems(touch, None) == [
        "the AI review did not run; sustainability changes always need one"
    ]


def test_a_failing_gate_lists_every_failure():
    result = {
        "head_sha": "a" * 40,
        "sustainability": {
            "touched": True,
            "entries": [],
            "removed": [],
            "traits": ["`x`: `recycled` None → True"],
            "rule_paths": [],
            "gate": {
                "state": "failure",
                "description": "1 problem",
                "failures": ["the AI review did not run; sustainability changes always need one"],
            },
        },
    }
    assert "the AI review did not run" in job_summary(result)
    assert "the AI review did not run" not in summary(result)


def test_website_can_be_a_list_of_sites():
    assert brand_site_names("https://prusament.com/") == ("prusament",)
    assert brand_site_names(["https://prusament.com/", "https://www.prusa3d.com/"]) == (
        "prusament",
        "prusa3d",
    )
    # Duplicates collapse, and a marketplace page is still not the brand's own site.
    assert brand_site_names(["https://a.com", "https://www.a.com", "https://amazon.com/x"]) == (
        "a",
    )
    assert brand_site_names(None) == ()


def test_a_source_on_any_of_the_brands_sites_counts_as_its_own():
    url = "https://blog.prusa3d.com/post"
    data = recycled(source_url=url)
    fetcher = FakeFetcher({url: PAGE})
    _, warnings = verify_sourced("recycled_content", data, fetcher, ("prusament", "prusa3d"))
    assert not any("not on the brand's own site" in w for w in warnings)
    _, warnings = verify_sourced("recycled_content", data, fetcher, ("prusament",))
    assert any("not on the brand's own site" in w for w in warnings)
