"""The contribution terms: acceptance detection and that every copy of the version agrees."""

import hashlib
import re
from pathlib import Path

import pytest

from ofd.contribution_terms import TERMS_PATH, VERSION, accepted

ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.parametrize(
    "body",
    [
        "- [x] I agree to the [contribution terms](https://example.com)",
        "Summary\n\n## Contribution terms\n- [X] I agree to the [contribution terms](x): ...",
        "* [x] I agree to the [contribution terms](x)",
        "Changes...\n*The submitter accepted the [contribution terms](x) (version 1.0).*",
    ],
)
def test_accepted(body):
    assert accepted(body, "User")


@pytest.mark.parametrize(
    "body",
    [
        None,
        "",
        "- [ ] I agree to the [contribution terms](https://example.com)",
        "I agree to the contribution terms",
        "Quoting: `[x] I agree` somewhere else",
    ],
)
def test_not_accepted(body):
    assert not accepted(body, "User")


def test_bots_are_exempt():
    assert accepted("", "Bot")


def test_the_terms_file_for_this_version_exists():
    text = (ROOT / TERMS_PATH).read_text(encoding="utf-8")
    assert f"*Version {VERSION}," in text


# Published terms never change: contributors accepted this exact text. If this fails,
# undo the edit and publish a new version (docs/contribution-terms/vX.Y.md) instead.
# Only update a hash here for a version that hasn't been merged to main yet.
PUBLISHED = {
    "docs/contribution-terms/v1.0.md": "3dde1e7b0967a79cadcf716727218215badbd6948350c950496daf959deb1f4e",
}


@pytest.mark.parametrize("rel", sorted(PUBLISHED))
def test_published_terms_are_unchanged(rel):
    # Line endings normalised, so a Windows checkout with CRLF passes too.
    digest = hashlib.sha256((ROOT / rel).read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    assert digest == PUBLISHED[rel], f"{rel} was edited after it was published"


def test_the_web_editor_uses_the_same_version():
    ts = (ROOT / "webui/src/lib/contributionTerms.ts").read_text(encoding="utf-8")
    assert re.search(rf"CONTRIBUTION_TERMS_VERSION = '{re.escape(VERSION)}'", ts)
    assert TERMS_PATH in ts


def test_templates_and_guides_link_the_current_terms():
    for rel in (
        "CONTRIBUTING.md",
        ".github/pull_request_template.md",
        ".github/PULL_REQUEST_TEMPLATE/data-addition.md",
        ".github/PULL_REQUEST_TEMPLATE/webui-changes.md",
        ".github/PULL_REQUEST_TEMPLATE/used-by-listing.md",
    ):
        text = (ROOT / rel).read_text(encoding="utf-8")
        assert TERMS_PATH.rsplit("/", 1)[-1] in text, rel
