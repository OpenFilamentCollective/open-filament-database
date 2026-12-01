"""The credit kit and the licence/attribution metadata the exports carry."""

import json
import sqlite3
import zipfile
from pathlib import Path

from ofd.builder.attribution import ATTRIBUTION_TEXT, LICENSE, attribution_fields
from ofd.builder.exporters.credit_exporter import BADGES, export_credit_kit
from ofd.builder.exporters.json_exporter import export_all_json, export_ndjson
from ofd.builder.exporters.sqlite_exporter import export_sqlite
from ofd.builder.models import Database

ROOT = Path(__file__).resolve().parent.parent
BADGES_DIR = ROOT / "docs" / "badges"


def test_credit_kit(tmp_path):
    export_credit_kit(str(tmp_path), str(BADGES_DIR))
    out = tmp_path / "credit"

    for name in BADGES:
        for suffix in (".svg", ".png", "@2x.png"):
            assert (out / f"{name}{suffix}").is_file()

    # The page itself lives on the main site; this URL only redirects there.
    assert "https://openfilamentdatabase.org/credit" in (out / "index.html").read_text()

    embed = (out / "embed.html").read_text()
    assert 'width="221" height="44"' in embed
    assert "ofd-badge-dark.svg" in embed

    with zipfile.ZipFile(out / "ofd-credit-kit.zip") as zf:
        names = set(zf.namelist())
    assert "ofd-credit-kit/README.txt" in names
    assert "ofd-credit-kit/ofd-badge-light.svg" in names
    assert len(names) == len(BADGES) * 3 + 1


def test_credit_kit_skips_without_badges(tmp_path):
    export_credit_kit(str(tmp_path), str(tmp_path / "no-badges-here"))
    assert not (tmp_path / "credit" / "index.html").exists()


def test_json_exports_carry_attribution(tmp_path):
    db = Database()
    export_all_json(db, str(tmp_path), "2026.1.1", "2026-01-01T00:00:00Z")
    export_ndjson(db, str(tmp_path), "2026.1.1", "2026-01-01T00:00:00Z")

    data = json.loads((tmp_path / "json" / "all.json").read_text())
    assert data["license"] == LICENSE
    assert data["attribution"] == attribution_fields()["attribution"]
    # The existing keys are still there.
    assert {"version", "generated_at", "brands", "filaments"} <= set(data)

    meta = json.loads((tmp_path / "json" / "all.ndjson").read_text().splitlines()[0])
    assert meta["_type"] == "meta"
    assert meta["attribution"]["text"] == ATTRIBUTION_TEXT


def test_sqlite_meta_carries_attribution(tmp_path):
    export_sqlite(Database(), str(tmp_path), "2026.1.1", "2026-01-01T00:00:00Z")
    with sqlite3.connect(tmp_path / "sqlite" / "filaments.db") as conn:
        meta = dict(conn.execute("SELECT key, value FROM meta"))
    assert meta["license"] == LICENSE
    assert meta["attribution"] == ATTRIBUTION_TEXT
    assert meta["version"] == "2026.1.1"
