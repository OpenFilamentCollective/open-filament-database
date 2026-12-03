# Instructions for AI coding agents

Read by Codex, Copilot, Cursor, Claude Code (through `CLAUDE.md`) and other agents. The
full guide to the repository (layout, commands, validation, CI, and the "Reviewer
Myths") is [`.github/copilot-instructions.md`](.github/copilot-instructions.md): read it
before changing anything.

## Pull request descriptions

Every pull request must show that its author accepted the
[contribution terms](docs/contribution-terms/v1.0.md). The required `Contribution terms`
check fails without it, and auto-merge (E23) refuses the PR. This includes PRs you open
for someone.

1. **Use the template.** Start the description from the template that fits the change and
   fill in every section:
   - data changes (brands, materials, filaments, variants, sizes, stores):
     [`.github/PULL_REQUEST_TEMPLATE/data-addition.md`](.github/PULL_REQUEST_TEMPLATE/data-addition.md)
   - web editor / code changes:
     [`.github/PULL_REQUEST_TEMPLATE/webui-changes.md`](.github/PULL_REQUEST_TEMPLATE/webui-changes.md)
   - a "Used by" listing:
     [`.github/PULL_REQUEST_TEMPLATE/used-by-listing.md`](.github/PULL_REQUEST_TEMPLATE/used-by-listing.md)
   - anything else: [`.github/pull_request_template.md`](.github/pull_request_template.md)

   `gh pr create --body` and the API skip GitHub's template, so copy it in yourself. Keep
   the "Contribution terms" section, and keep the checkbox line exactly as written: the
   check matches `- [x] I agree to the [contribution terms]`.

2. **Ask, then set the box from the answer.** The checkbox is the human's agreement, not
   yours, so before you open the PR (or edit its description), ask the person you are
   working for whether they accept the contribution terms. Give them the one-line summary
   and the link:

   > This repo requires accepting its contribution terms
   > (https://github.com/SimplyPrint/open-filament-database/blob/main/docs/contribution-terms/v1.0.md):
   > the contribution is MIT-licensed, SimplyPrint may also use it under other licence
   > terms, and you're allowed to submit it. Do you accept them?

   - **Yes:** write the box ticked (`- [x]`) in the PR body.
   - **No, or no answer:** write it unticked (`- [ ]`) and tell them the check stays red
     until they tick it on the PR.

   Skip the question only when they already answered it in this session, or their own
   instructions (e.g. a personal `CLAUDE.md` / `AGENTS.md`) say they accept the terms for
   this repository. Then use that answer. Never tick the box without one of these.

3. **No template fits?** Still add the section at the end of the description:

   ```markdown
   ## Contribution terms
   - [ ] I agree to the [contribution terms](https://github.com/SimplyPrint/open-filament-database/blob/main/docs/contribution-terms/v1.0.md): my contribution is MIT-licensed, SimplyPrint may also use it under other licence terms, and I'm allowed to submit it.
   ```

   with the box set from their answer, as in step 2.

Editing a PR description re-runs the check, so fixing a missing or unticked box needs no
new commit.
