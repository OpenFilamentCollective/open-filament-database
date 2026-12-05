# Automated review

Every pull request gets one comment from the bot, updated on each push. It is written for the contributor and sticks to what needs doing. This page covers why it says what it says.

## What it checks

1. **Scripts** check every changed file against the mistakes maintainers kept fixing by hand: template temperatures, a datasheet link that is really a shop page, a multi-colour spool with one hex, a changed `id`, and similar. 🔴 means wrong, 🟡 very likely wrong, 🔵 worth a look.
   - UUIDs and `moved_from` are not part of the review. The `Validate data - uuids` and `Validate data - uuid continuity` checks own them, because they understand moves and merges and the diff doesn't.
2. **History**: a value being set back to one another contributor already replaced shows up as going "back and forth". The comment asks for the value's source in the PR description.
3. **The AI review** reads the diff and the sources the PR links to, and looks up data the PR left empty.
   - Anything it finds arrives as a suggestion. **Commit suggestion** applies it, and a script has already re-fetched its source.
   - When it finds nothing, it says nothing.
   - It never asks contributors to fill in fields, or to "confirm" a page. It opens the page itself.
   - Its findings are opinions. When one cites a page, a script re-checks it on the brand's site for auto-merge.
   - Whatever it cites from a datasheet or page is linked. A finding that cites one without a link is dropped, unless it is a 🔴 error.

Committing the bot's own suggestions doesn't trigger another AI pass: the last one is carried forward.

## The comment

The summary comment holds only what the contributor needs:

- what the PR does, with links to the datasheets the review read;
- what to fix, each with its source where there is one: script findings, AI findings that couldn't go on a line of the diff, values that went back and forth, and data found outside the diff to add by hand;
- how many comments and suggestions are on the diff;
- one line when the sustainability data or a claimed brand holds the PR;
- a **✏️ Fix in the web editor** link, only when there is something to fix;
- one **🤖 Auto-merge:** line: whether the PR can merge on its own tonight, or what needs a maintainer. It leaves out what only the Auto-merge check can judge (the other checks, conflicts, the hour), so the check still decides;
- at the end, the maintainers' **LGTM & merge** link.

On the diff, a comment is a finding and its source, and a suggestion lists each value with its source.

What used to be in the comment for maintainers is elsewhere now:

- the full auto-merge checklist: the `auto-merge` label, and the reasons on the **Auto-merge** check;
- the model and its cost, why an AI review didn't complete, the sustainability problems, who set a back-and-forth value when, sources that couldn't be read, and which changed values were proven: the job summary of the AI review run (the `Sustainability sources` check's Details link opens it);
- everything else: the run's `ai-review-<PR>` artifact (`review.json`).

## Auto-merge

The **Auto-merge** check decides. Eligible PRs merge once a night, at 22:00 Copenhagen time, before the 00:00 import, if every check has been green for at least an hour by then. A PR that becomes eligible after 21:00 waits for the next night. Adding the `hold` label stops it.

While a PR passes the check, it also carries the green `auto-merge` label, so the PR list shows what a nightly sweep will merge. The bot adds the label only when auto-merge is `on`; in shadow mode it removes any it finds. A closed PR keeps whatever label it had, so the label doesn't show who merged it. The label only reflects the check and decides nothing; removing it by hand doesn't stop a merge. Use `hold` for that. To switch auto-merge off, delete the label from the repo too: nothing runs in off mode to remove it.

| The PR... | Bar |
|---|---|
| **adds** data: a new brand, filament, colour, spool, store or logo | Merges unless the AI review raises a 🔴 error on it. |
| **changes** a value a script can check (temperatures, drying, fan, flow, enclosure, datasheets, TD, GTIN, article number) | The value must be proven by a script on the brand's own site. |
| **changes** any other value, such as a name, colour, trait or link | Merges unless the AI review raises a 🔴 error on it, like new data. |
| **deletes**, renames or removes anything, changes an `id`, `uuid` or `slicer_ids`, or sets `moved_from` (even in a new file) | Always needs a maintainer. |

It never auto-merges claimed brands (their representative signs off) or sustainability data. Mechanical data follows the table above, like any other value. The author must also have accepted the [contribution terms](../CONTRIBUTING.md#contribution-terms). The full checklist (E1–E23) is in [`ofd/automerge/eligibility.py`](../ofd/automerge/eligibility.py) and on each PR's Auto-merge check.

## Sustainability data

Sustainability figures feed CO2 calculations, so the `Sustainability sources` status fails closed. Every figure must be on its source, verbatim, and confirmed by the AI review. See [the manual](manual.md#-sustainability-data). When the status fails, its Details link lists the problems.

Mechanical values (`mechanical` on filaments) get the same checks: each one should be on its data sheet, verbatim, and confirmed by the AI review. They feed no CO2 figure, so they don't hold a PR back the way sustainability data does: a problem with one is a note in the review comment and on the status, never a failure. Auto-merge still waits for a maintainer while a mechanical value doesn't match its data sheet (E22). See [the manual](manual.md#-mechanical-data).

A maintainer who has checked a figure by hand can add the `sustainability-verified` label. A later push that touches sustainability data removes the label again.

A PR that changes the rules themselves (the schemas, `ofd/review/sustainability.py`, this workflow) needs a maintainer's eyes. That requirement is already met when a maintainer opened the PR.

## Commands

- `/review` (maintainers): run a fresh AI review.
- `ai-review` label: the same.
- `hold` label: stop auto-merge.
- `auto-merge` label: set by the bot, see [Auto-merge](#auto-merge).

## Feedback to web-editor contributors

Web-editor contributors (often without a GitHub account) see the PR's review comments in the editor, next to the fields they are about. See [Review feedback](webui.md#review-feedback) for the details. As a maintainer:

- **Everything you write counts**, as do the inline findings of the latest AI run.
- **Start a comment with "Note"** ("Note to self: …", "Note: this is fine") to keep it between maintainers.
- **Resolve a thread** to drop it, e.g. an AI finding that is wrong.
- **Close the PR** to hand it back: the contributor is sent the feedback and a link to fix it in the editor, and resubmitting opens a new PR.
- **Close with a comment starting "Reject"** ("Rejected: duplicate of #800") to turn it down instead; the rest of the comment is sent as the reason.
- **"Fix in the web editor"** in the AI summary footer (shown when the review found something to fix) loads the PR into the editor for you too, to push a fix yourself.

Known gaps are listed in [ai-review-known-issues.md](ai-review-known-issues.md).
