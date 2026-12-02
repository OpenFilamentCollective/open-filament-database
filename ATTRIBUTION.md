# Crediting the Open Filament Database

**Using the Open Filament Database? Please credit it where the data is used, or in your website's footer, like:**

> Filament data from [Open Filament Database](https://openfilamentdatabase.org)

```html
Filament data from <a href="https://openfilamentdatabase.org">Open Filament Database</a>
```

Or use a badge:

[![Filament data from Open Filament Database](docs/badges/ofd-badge-light.svg)](https://openfilamentdatabase.org)

All badges, snippets, an iframe embed and downloads are in the **[credit kit](https://openfilamentdatabase.org/credit)**.

---

## Why we ask

OFD is free to use under the [MIT licence](LICENSE), and it's facilitated and maintained by [SimplyPrint](https://simplyprint.io/). It only grows when people who use the data also help add to it. A visible credit is how your users find the database and fix what's missing, and every fix makes the data better for you and everyone else.

If you can, also invite your users to contribute, for example: "Missing or wrong filament? [Add it to the Open Filament Database](https://openfilamentdatabase.org)." And if you correct data in your own copy, please send the fix back.

## Badges

| | Preview | Use it for |
|---|---|---|
| Light | [![Filament data from Open Filament Database](docs/badges/ofd-badge-light.svg)](https://openfilamentdatabase.org) | Website footers and credits pages on light backgrounds |
| Dark | [![Filament data from Open Filament Database](docs/badges/ofd-badge-dark.svg)](https://openfilamentdatabase.org) | The same, on dark backgrounds |
| Flat | [![Filament data from Open Filament Database](docs/badges/ofd-badge-flat.svg)](https://openfilamentdatabase.org) | READMEs and docs |

```html
<a href="https://openfilamentdatabase.org"><img src="https://api.openfilamentdatabase.org/credit/ofd-badge-light.svg" alt="Filament data from Open Filament Database" width="221" height="44"></a>
```

```markdown
[![Filament data from Open Filament Database](https://api.openfilamentdatabase.org/credit/ofd-badge-flat.svg)](https://openfilamentdatabase.org)
```

Swap `light` for `dark` or `flat` as needed. Every badge comes as SVG, PNG and PNG @2x. The [credit kit](https://openfilamentdatabase.org/credit) also has a version that follows the visitor's light/dark setting, an iframe embed, jsDelivr CDN links, and a zip with everything. You're welcome to download the files and host them yourself.

## What the licence requires

MIT only requires that the copyright and permission notice ([`LICENSE`](LICENSE)), starting "Copyright © 2025 SimplyPrint ApS and the Open Filament Database contributors", is kept with copies of the data. The visible credit isn't a legal requirement. It's what we ask of everyone, and it's required to be [listed under "Used by"](docs/used-by.md) in our README.

The exports also carry `license` and `attribution` fields (in `api/v1/index.json`, `json/all.json`, the first line of `json/all.ndjson`, and the SQLite `meta` tables), so the credit travels with the data.
