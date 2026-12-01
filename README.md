<img align="left" width="80" height="80" src="docs/img/logo.png">
<div style="display: flex; flex-wrap: wrap; gap: 4px; align-items: center;">
  <img src="https://github.com/OpenFilamentCollective/open-filament-database/actions/workflows/validate_data.yaml/badge.svg?v=1">
  <img src="docs/img/badges/brands.svg">
  <img src="docs/img/badges/filaments.svg">
  <img src="docs/img/badges/variants.svg">
  <img src="docs/img/badges/stores.svg">
  <a href="https://simplyprint.io/"><img src="https://img.shields.io/badge/facilitated_%26_maintained_by-SimplyPrint-blue"></a>
</div>

# Open Filament Database

**The open, community-driven database of 3D-printing filaments, facilitated and maintained by [SimplyPrint](https://simplyprint.io/).**

Filament data has always been scattered. Every slicer, print-farm tool, spool manager and NFC-tag project kept its own partial, hand-copied list; manufacturer specs lived in PDFs and shop pages; and the same mistake had to be fixed in a dozen places. The Open Filament Database puts it in one place: brands, materials, filament product lines, colour variants, spool sizes, specs, and the stores that sell them.

OFD is facilitated and maintained by the SimplyPrint team, and it's the main driver behind the material database in the [SimplyPrint](https://simplyprint.io/) platform. We chose to open-source it and make it community-driven so that slicers, printer software, spool managers, NFC tag formats ([OpenPrintTag](https://specs.openprinttag.org/)) and anyone else can build on the same data, and every correction made by anyone benefits everyone.

The SimplyPrint team does the work that keeps it running: we develop and host the cloud editor, the API and the validation tooling, keep contributing as easy as possible (no GitHub account needed), and check every contribution: automated checks and an AI review on all of them, and our own reviewers on most.

> ✍️ **Missing a filament, or spotted a mistake? [Add or fix it in the editor](https://openfilamentdatabase.org/)**: no install and no GitHub account needed.

The data is free to use under MIT and powers [SimplyPrint, 3D PrintForce and more](#-used-by). If you build on it, please [credit the project and point your users here to contribute](ATTRIBUTION.md); the more people add to it, the better it gets for everyone.

---

## ✍️ Contributing

The fastest way to add, fix, or correct data is the cloud editor — no install required:

> 👉 **<https://openfilamentdatabase.org/>**

Browse brands → materials → filaments → variants → sizes, edit fields, upload logos, and submit your changes as a pull request straight from the browser. The editor validates schema, logos, and store references in-page before submitting, so most mistakes are caught up front.

You can sign in two ways:

- **GitHub** — your edits become a pull request opened **from your own fork**, attributed to you on your GitHub profile.
- **SimplyPrint** — your edits become a pull request opened by our **bot account**, without your name, and you get an email when it's merged, closed or needs changes. No GitHub account needed. Rate-limited per IP (default 5 submissions/hour).

By submitting, you agree to the [contribution terms](CONTRIBUTING.md#contribution-terms): your contribution is MIT-licensed, SimplyPrint may also use it under other licence terms, and you're allowed to submit it. Every contribution is checked automatically. Most are reviewed by our team; some data changes merge automatically once every check passes.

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

Using the Open Filament Database? Please credit it where the data is used, or in your website's footer, like:

> Filament data from [Open Filament Database](https://openfilamentdatabase.org)

Or use a badge:

[![Filament data from Open Filament Database](docs/badges/ofd-badge-light.svg)](https://openfilamentdatabase.org)

Badges, snippets, an iframe embed and downloads are in the **[credit kit](https://openfilamentdatabase.org/credit)**. See [ATTRIBUTION.md](ATTRIBUTION.md) for details.

---

## 🌍 Used by

- **[SimplyPrint](https://simplyprint.io/)** — the cloud 3D-printer management platform. OFD powers SimplyPrint's material and filament database.
- **[3D PrintForce](https://3dprintforce.com/)** — pricing and shop software for people who sell 3D prints. Uses OFD for its filament library.
- **[ofd-to-spoolman](https://github.com/csmarshall/ofd-to-spoolman)** — merges OFD and SpoolmanDB into one external filament catalog for Spoolman.
- **[RollCall](https://github.com/sirmeili/rollcall)** — self-hosted Bambu Lab filament inventory with RFID scanning. Uses OFD for its filament catalog.
- **[Rollcall](https://github.com/tronyx/rollcall)** — self-hosted inventory for 3D printer equipment, filament and accessories. Uses OFD for its filament catalog.
- **[Spool Inventory](https://github.com/andrei20092222-sudo/Spool-Inventory)** — filament inventory for Home Assistant. Its built-in filament catalog is OFD.
- **[Spool Programmer](https://apps.apple.com/us/app/spool-programmer/id6753324939)** — iOS app for programming Anycubic RFID spool tags. Imports filament profiles from OFD.
- **[SpoolHub](https://github.com/spoolhub/spoolhub)** — self-hosted filament management system. Uses OFD to add brands and filaments.
- **[Stellio](https://stellio-app.com/)** — 3D file manager for makers. Uses OFD to create spools from its filament catalog.
- **[Toona](https://github.com/dmellok/toona)** — desktop app that adds third-party filaments to Bambu Studio, using OFD data.

**Is your project using the Open Filament Database?** See [the criteria for being listed](docs/used-by.md) and [request a listing](https://github.com/OpenFilamentCollective/open-filament-database/issues/new?template=used-by-listing.yml).

---

## 📚 More documentation

- [Contributing guide and contribution terms](CONTRIBUTING.md) — how to contribute, and the terms that apply
- [Attribution guide](ATTRIBUTION.md) — how to credit OFD, with badges and snippets ([credit kit](https://openfilamentdatabase.org/credit))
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

Logos aren't covered by the MIT licence, and nothing in OFD gives anyone rights in trademarks such as brand names. Logos and trademarks belong to their owners and are included only to identify brands and their products.

---

## 🔗 Related projects

- [OpenPrintTag spec](https://specs.openprinttag.org/) — NFC data format that consumes OFD UUIDs
- [`slicer-profiles-db`](https://github.com/SimplyPrint/slicer-profiles-db) — SimplyPrint's companion repo mapping OFD filaments to slicer profiles
