# Getting listed under "Used by"

The [README](../README.md#-used-by) lists projects that build on the Open Filament Database and give back to it. The list exists to show that OFD is used, and to send people to projects that help it grow. It isn't advertising space, a partner directory, or a place for cross-promotion.

## Criteria

A project is listed when **all** of these are true:

1. **It ships OFD data today.** The integration is released and publicly available, whether free, open source, or commercial. Planned or in-development integrations are welcome to apply once they ship.
2. **OFD is a meaningful data source.** The project uses OFD data for something its users see or rely on, such as a filament picker, a material library, spool tracking, or slicer presets. Linking to OFD isn't enough on its own.
3. **It credits OFD visibly.** Users can see that the data comes from the Open Filament Database, with a link to <https://openfilamentdatabase.org/>, in a footer, a credits or about page, or next to where the data is shown. A mention only in source code, a LICENSE file, or a changelog doesn't count. See [ATTRIBUTION.md](../ATTRIBUTION.md) for wording.
4. **It encourages users to contribute.** Somewhere users meet the data, they're invited to add missing filaments or fix wrong ones on <https://openfilamentdatabase.org/>.
5. **It keeps the MIT notice** with any copies of the data it redistributes, as the [licence](../LICENSE) requires.

## How to apply

Open a **[listing request](https://github.com/OpenFilamentCollective/open-filament-database/issues/new?template=used-by-listing.yml)** with:

- a link to the project,
- a link or screenshot showing where OFD is credited,
- a link or screenshot showing where users are invited to contribute,
- one line describing what the project uses OFD for.

A maintainer checks it and adds the entry. If you'd rather open the pull request yourself, edit the "Used by" section of the README and use the listing PR template: add `&template=used-by-listing.md` to the URL of the "Open a pull request" page and fill in the checklist.

## Entry format

```markdown
- **[Project name](https://example.com/)** — what it is, and what it uses OFD for, in one line.
```

Keep it factual and under about 150 characters: no slogans, superlatives, or calls to action. SimplyPrint, which facilitates and maintains the project, is listed first; other projects follow in the order they were added.

## Staying on the list

We check entries from time to time. An entry is removed if the credit or the contribution link disappears, the project stops using OFD, or it's no longer publicly available. You can re-apply once it meets the criteria again.

Maintainers have the final say on listings. Being listed isn't an endorsement by the Open Filament Database or SimplyPrint.
