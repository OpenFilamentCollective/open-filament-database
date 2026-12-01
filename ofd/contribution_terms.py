"""
Whether a pull request's author accepted the contribution terms.

A PR shows acceptance in one of two ways:

- the web editor ends the PR body with "The submitter accepted the [contribution terms](...)",
  after the user ticked the box and the server checked it (webui/src/lib/contributionTerms.ts);
- a PR opened on GitHub has the ticked checkbox from the pull request templates:
  "- [x] I agree to the [contribution terms](...)".

Bots aren't contributors, so their PRs don't need it.

Used by the auto-merge checklist (E23) and by the "Contribution terms" check, which runs
this file on its own from the base branch: ``python -I ofd/contribution_terms.py``, with the
PR body and author type in the ``PR_BODY`` and ``PR_AUTHOR_TYPE`` environment variables.
Standard library only, so that check needs no install.
"""

import os
import re
import sys

# Keep in step with webui/src/lib/contributionTerms.ts and docs/contribution-terms/.
VERSION = "1.0"
TERMS_PATH = f"docs/contribution-terms/v{VERSION}.md"

_CHECKBOX = re.compile(r"^\s*[-*]\s*\[[xX]\]\s*I agree to the \[contribution terms\]", re.MULTILINE)
_EDITOR_LINE = re.compile(r"The submitter accepted the \[contribution terms\]")


def accepted(body: str | None, author_type: str | None = None) -> bool:
    """True if the PR body shows the author accepted the terms, or the author is a bot."""
    if (author_type or "").lower() == "bot":
        return True
    body = body or ""
    return bool(_CHECKBOX.search(body) or _EDITOR_LINE.search(body))


def main() -> int:
    if accepted(os.environ.get("PR_BODY"), os.environ.get("PR_AUTHOR_TYPE")):
        print("The contribution terms were accepted.")
        return 0
    # The ::error:: line shows as an annotation on the check, not only in the log.
    print(
        "::error title=Contribution terms::Tick the contribution-terms box in the pull "
        "request description."
    )
    print(
        "Please accept the contribution terms: add this line to the pull request description "
        "and tick it.\n\n"
        "- [x] I agree to the [contribution terms](https://github.com/OpenFilamentCollective/"
        f"open-filament-database/blob/main/{TERMS_PATH})\n\n"
        "This check re-runs when you edit the description."
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
