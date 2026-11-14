<img align="left" width="80" height="80" src="docs/img/logo.png">
<div style="display: flex; flex-wrap: wrap; gap: 4px; align-items: center;">
  <img src="https://github.com/OpenFilamentCollective/open-filament-database/actions/workflows/validate_data.yaml/badge.svg?v=1">
  <img src="docs/img/badges/brands.svg">
  <img src="docs/img/badges/filaments.svg">
  <img src="docs/img/badges/variants.svg">
  <img src="docs/img/badges/stores.svg">
  <a href="https://simplyprint.io/"><img src="https://img.shields.io/badge/facilitated_by-SimplyPrint-blue"></a>
</div>

# Open Filament Database

**The open, community-driven database of 3D-printing filaments, facilitated by [SimplyPrint](https://simplyprint.io/).**

Filament data has always been scattered. Every slicer, print-farm tool, spool manager and NFC-tag project kept its own partial, hand-copied list; manufacturer specs lived in PDFs and shop pages; and the same mistake had to be fixed in a dozen places. The Open Filament Database puts it in one place: brands, materials, filament product lines, colour variants, spool sizes, specs, and the stores that sell them.

OFD is facilitated by the SimplyPrint team and is the main driver behind the material database in the [SimplyPrint](https://simplyprint.io/) platform. We chose to open-source it and make it community-driven so that slicers, printer software, spool managers, NFC tag formats ([OpenPrintTag](https://specs.openprinttag.org/)) and anyone else can build on the same data, and every correction made by anyone benefits everyone. SimplyPrint hosts the cloud editor and API, maintains the tooling, and reviews contributions alongside community maintainers.

The data is free to use under MIT. If you build on it, please [credit the project and point your users here to contribute](ATTRIBUTION.md); the more people add to it, the better it gets for everyone.

---

## 🌍 Used by

- **[SimplyPrint](https://simplyprint.io/)** — the cloud 3D-printer management platform. OFD powers SimplyPrint's material and filament database.

**Is your project using the Open Filament Database?** See [the criteria for being listed](docs/used-by.md) and [request a listing](https://github.com/OpenFilamentCollective/open-filament-database/issues/new?template=used-by-listing.yml).

---

## ✍️ Contributing

The fastest way to add, fix, or correct data is the cloud editor — no install required:

> 👉 **<http://openfilamentdatabase.org/>**

Browse brands → materials → filaments → variants → sizes, edit fields, upload logos, and submit your changes as a pull request straight from the browser. The editor validates schema, logos, and store references in-page before submitting, so most mistakes are caught up front.

You can sign in two ways:

- **GitHub** — your edits become a pull request opened **from your own fork**, attributed to you on your GitHub profile.
- **SimplyPrint** — your edits become a pull request opened by our **bot account**, with attribution back to you in the PR body. No GitHub account needed. Rate-limited per IP (default 5 submissions/hour).

### Editing locally instead

If you'd rather work from a clone — for offline edits, running the Python validator against your own data, bulk imports, or developing the WebUI itself — see [docs/contributing-locally.md](docs/contributing-locally.md). For editing JSON files by hand without the WebUI, see the [manual editing guide](docs/manual.md).

---

## 🔌 Using the data (API)

The full dataset is published as a static REST API, with bulk JSON / NDJSON / SQLite / CSV downloads alongside it. The landing page documents the URL shape, endpoints, and examples:

> 👉 **<https://api.openfilamentdatabase.org/>**

Address entities by **path**, e.g. `/api/v1/brands/{brand}/materials/{MATERIAL}/filaments/{filament}/variants/{variant}.json`.

Filaments are also published as **ready-to-import [OrcaSlicer presets](docs/orcaslicer.md)** — per filament, or per brand as a zip. Download one and import it with File → Import → Import Configs.

For [Spoolman](https://github.com/Donkie/Spoolman) users there is a **[ready-made external filament catalog](docs/spoolman.md)** — set `EXTERNAL_DB_URL` and most filaments show up in Spoolman's dropdown.

> ℹ️ UUID-based lookups are still supported for integrations that need stable opaque identifiers (NFC tags, slicer profiles), but path-based addressing is what we recommend for everyone else — it's human-readable and stable across cosmetic renames.

---

## 🙌 Crediting the project

If you use OFD data in anything public (an app, a website, a slicer, a plugin, firmware, or a dataset), we ask that you:

1. **Say where the data comes from**: a visible "Filament data from the [Open Filament Database](https://openfilamentdatabase.org/)" in your footer, credits/about page, or next to where the data shows up.
2. **Point your users here to contribute**: for example "Missing or wrong filament? [Add it to the Open Filament Database](https://openfilamentdatabase.org/)."
3. **Send fixes upstream** instead of only patching your own copy.

The MIT licence doesn't require the first three, but it's how the project keeps growing. Copy-paste snippets and the full details are in **[ATTRIBUTION.md](ATTRIBUTION.md)**. Projects that do this can [get listed under "Used by"](docs/used-by.md).

---

## 📚 More documentation

- [Attribution guide](ATTRIBUTION.md) — how to credit OFD, with copy-paste snippets
- [Getting listed under "Used by"](docs/used-by.md) — criteria and how to apply
- [WebUI guide](docs/webui.md) — features, modes, configuration
- [OrcaSlicer guide](docs/orcaslicer.md) — downloading and importing the generated filament presets
- [Spoolman guide](docs/spoolman.md) — using the database as Spoolman's external filament catalog
- [Manual editing guide](docs/manual.md) — editing JSON files by hand
- [Validation guide](docs/validation.md) — running the validator, understanding errors
- [Local contributing guide](docs/contributing-locally.md) — full fork → clone → PR walkthrough
- [Pull request guide](docs/pull-requesting.md) — opening a PR from your fork
- [Software installation](docs/installing-software.md) — Git, Python, Node.js setup (local route only)

---

## 📜 License

MIT. See [`LICENSE`](LICENSE). The data is free to use, redistribute, and embed in commercial products. The licence requires that the copyright and permission notice is kept with copies of the data; on top of that, we ask everyone who uses OFD in a public product to [credit it](ATTRIBUTION.md).

---

## 🔗 Related projects

- [OpenPrintTag spec](https://specs.openprinttag.org/) — NFC data format that consumes OFD UUIDs
- [`slicer-profiles-db`](https://github.com/SimplyPrint/slicer-profiles-db) — SimplyPrint's companion repo mapping OFD filaments to slicer profiles
