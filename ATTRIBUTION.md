# Crediting the Open Filament Database

The Open Filament Database (OFD) is free to use under the [MIT licence](LICENSE), including in commercial products. It's facilitated by [SimplyPrint](https://simplyprint.io/) and kept up to date by everyone who contributes to it.

OFD only works if people who use the data also help grow it. Every project that builds on OFD and sends its users back to contribute makes the data better for every other project, including yours. So we ask everyone who uses it in public to do three things.

## What we ask

If you use OFD data in anything available to the public (an app, a website, a slicer, a plugin, firmware, print-farm software, or a derived dataset):

1. **Say where the data comes from.** Show a visible credit such as "Filament data from the Open Filament Database", linked to <https://openfilamentdatabase.org/>. Put it where your users will see it: a footer, a credits or about page, a settings screen, or next to the filament picker. A mention that only exists in your source code or a LICENSE file isn't enough.
2. **Point your users here to contribute.** Wherever someone could notice that a filament is missing or wrong, link them to the editor, for example: "Missing or wrong filament? Add it to the Open Filament Database." The editor runs in the browser and needs no GitHub account.
3. **Send fixes upstream.** If you correct or add data, contribute it back instead of only patching your own copy, so other projects get the fix too.

## What the licence requires, and what we ask

| | Required by the MIT licence | Asked of everyone using OFD publicly | Required for a ["Used by"](docs/used-by.md) listing |
|---|:---:|:---:|:---:|
| Keep the copyright and permission notice ([`LICENSE`](LICENSE)) with copies or substantial portions of the data | ✅ | ✅ | ✅ |
| Visible credit to OFD with a link | | ✅ | ✅ |
| Invite your users to contribute | | ✅ | ✅ |
| Send fixes upstream | | ✅ | |

The MIT licence doesn't legally require the visible credit or the contribution link. We ask for them because they're what keeps an open dataset alive, and we only list projects in the README that do them.

## Copy-paste snippets

**Plain text**

```text
Filament data from the Open Filament Database (https://openfilamentdatabase.org), available under the MIT licence. Missing or wrong filament? Add it at https://openfilamentdatabase.org
```

**HTML** (footer or credits page)

```html
Filament data from the <a href="https://openfilamentdatabase.org">Open Filament Database</a>.
Missing or wrong filament? <a href="https://openfilamentdatabase.org">Add it to the database</a>.
```

**Markdown** (README or docs)

```markdown
Filament data from the [Open Filament Database](https://openfilamentdatabase.org) (MIT).
Missing or wrong filament? [Add it to the database](https://openfilamentdatabase.org).
```

**Short form**, when space is tight (a tooltip, a small label in a picker):

```text
Data: Open Filament Database
```

Link it to <https://openfilamentdatabase.org/> wherever links are possible.

## Machine-readable attribution

The published exports carry the same information, so it travels with the data:

- `api/v1/index.json` and `json/all.json` have top-level `license` and `attribution` fields.
- The first line of `json/all.ndjson` (the `meta` record) has the same fields.
- The SQLite databases have `license`, `attribution`, `attribution_guide` and `contribute_url` rows in the `meta` table.

## Questions

If you're not sure whether your use is covered, or you want to check that your credit works, [open an issue](https://github.com/OpenFilamentCollective/open-filament-database/issues/new). If your project meets the criteria, you can also [get it listed under "Used by"](docs/used-by.md).
