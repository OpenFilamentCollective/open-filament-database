"""What ``post`` puts on the PR, and what it leaves for maintainers in the job summary.

The comment is for the contributor: no cost, model, commit, workflow run or auto-merge
reasoning (the `auto-merge` label and the Auto-merge check cover that). What a
maintainer may still want goes to the run's job summary.
"""

from ofd.review import run
from ofd.review.github import GitHubError

HEAD = "a" * 40


class FakeGitHub:
    GitHubError = GitHubError

    def __init__(self):
        self.comments = []
        self.statuses = []

    def pull_request(self, repo, number):
        return {"head": {"sha": HEAD}, "labels": []}

    def api_list(self, path):
        return []

    def set_status(self, *args):
        self.statuses.append(args)

    def upsert_comment(self, repo, number, existing, body):
        self.comments.append(body)

    def create_review(self, *args):
        pass

    def find_marker_comment(self, *args):
        return None


def _result():
    return {
        "pr": 1,
        "repo": "o/r",
        "head_sha": HEAD,
        "has_data": True,
        "labels": [],
        "findings": [],
        "flipflops": [],
        "claimed_brands": {},
        "comments": [],
        "spent_usd": 0.02,
        "model": {
            "model": "claude-haiku-5-5",
            "cost_usd": 0.02,
            "summary": "Fine.",
            "findings": [],
        },
        "sources": [
            {"url": "https://acme.example/tds.pdf", "ok": True},
            {"url": "https://acme.example/pla", "ok": False, "error": "HTTP 429"},
        ],
        "sustainability": {
            "touched": False,
            "entries": [],
            "removed": [],
            "traits": [],
            "rule_paths": [],
            "log_changed": False,
        },
    }


def test_the_comment_is_for_the_contributor_and_the_rest_goes_to_the_run(monkeypatch, tmp_path):
    details = tmp_path / "step-summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(details))
    monkeypatch.setenv("GITHUB_SERVER_URL", "https://github.com")
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    monkeypatch.setenv("GITHUB_RUN_ID", "42")
    monkeypatch.setenv("OFD_WEBUI_URL", "https://ofd.example")
    fake = FakeGitHub()
    monkeypatch.setattr(run, "github", fake)

    assert run.post("o/r", _result()) == 0
    (body,) = fake.comments
    # One short auto-merge line stays; its reasoning is on the Auto-merge check.
    assert "🤖 **Auto-merge:** off, a maintainer merges this." in body
    for gone in (
        "Auto-merge check",
        "actions/runs",
        "claude-haiku",
        "$0.02",
        "aaaaaaa",
        "acme.example",
    ):
        assert gone not in body.replace(f"sha={HEAD}", "")
    assert body.rstrip().splitlines()[-1] == (
        "**Maintainers:** [✅ LGTM & merge](https://ofd.example/review/merge/1)"
    )
    # The gate's status still links the run, where the details are.
    assert fake.statuses[0][-1] == "https://github.com/o/r/actions/runs/42"

    text = details.read_text()
    assert "`claude-haiku-5-5`, $0.02" in text
    assert "<https://acme.example/pla> (HTTP 429)" in text
    assert "tds.pdf" not in text


def test_no_job_summary_outside_actions(monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    fake = FakeGitHub()
    monkeypatch.setattr(run, "github", fake)
    assert run.post("o/r", _result()) == 0
    assert len(fake.comments) == 1


def _failing_result():
    result = _result()
    # A change to the sustainability rules always fails the gate.
    result["sustainability"]["rule_paths"] = ["docs/sustainability.md"]
    return result


def test_a_failing_gate_says_why_before_failing_the_step(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setattr(run, "github", FakeGitHub())

    assert run.post("o/r", _failing_result()) == 1
    err = capsys.readouterr().err
    assert "::error title=Sustainability sources::#1: gate failure:" in err
    assert "fails on purpose" in err


def test_a_passing_gate_logs_no_error(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setattr(run, "github", FakeGitHub())

    assert run.post("o/r", _result()) == 0
    assert "::error" not in capsys.readouterr().err


def test_a_failing_gate_says_why_when_the_head_moved(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    fake = FakeGitHub()
    # The head moves after the up-front head_moved() check, before the comment.
    fake.pull_request = lambda repo, number: {"head": {"sha": "b" * 40}, "labels": []}
    monkeypatch.setattr(run, "github", fake)
    monkeypatch.setattr(run, "head_moved", lambda *a: False)

    assert run.post("o/r", _failing_result()) == 1
    err = capsys.readouterr().err
    assert "during the review; not commenting" in err
    assert "::error title=Sustainability sources::" in err


def test_the_log_lists_the_first_failures_and_counts_the_rest(capsys):
    gate = {
        "state": "failure",
        "description": "12 problems; see Details",
        "failures": [f"problem {i}" for i in range(12)],
    }
    assert run._gate_exit(7, gate) == 1
    err = capsys.readouterr().err
    assert "  - problem 9" in err
    assert "problem 10" not in err
    assert "  - and 2 more" in err


def test_annotations_escape_newlines_and_percent_signs():
    assert run._annotation("50%\nnext") == "50%25%0Anext"
