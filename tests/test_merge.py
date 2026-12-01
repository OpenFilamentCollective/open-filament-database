"""Tests for spool pairing and sizes merging in ofd/merge.py, and the merge_data flow.

The pairing rule is shared with the web editor (webui/src/lib/utils/spoolPairing.ts),
so these tests pin it pass by pass.
"""

import argparse
import json
import shutil
import struct
import zlib
from pathlib import Path

import pytest

from ofd.commands.uuid import run_check
from ofd.merge import merge_sizes, merge_trees, pair_sizes, spools_compatible
from ofd.scripts.merge_data import MergeDataScript
from ofd.uuids import find_lost_uuids, iter_entities


def spool(**fields) -> dict:
    """A 1000 g / 1.75 mm spool row with ``fields`` on top."""
    return {"filament_weight": 1000, "diameter": 1.75, **fields}


# --------------------------------------------------------------------------- #
# spools_compatible
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    ("a", "b"),
    [
        (spool(), spool()),
        # Refill-ness may be spelled either way.
        (spool(spool_refill=True), spool(container_material="refill")),
        # Only one side has barcodes / an article number: nothing contradicts.
        (spool(gtin="5903175652225"), spool()),
        (spool(article_number="80446"), spool()),
        # gtin and ean are one pool of barcodes; one shared code is enough.
        (spool(gtin="5903175652225"), spool(ean="5903175652225")),
        (spool(gtin="111", ean="222"), spool(ean="222")),
        # Values are compared stripped; blank values count as absent.
        (spool(article_number=" 80446 "), spool(article_number="80446")),
        (spool(gtin="  ", ean=""), spool(gtin="5903175652225")),
        (spool(article_number=""), spool(article_number="80446")),
        # A non-refill container material is not a refill.
        (spool(container_material="plastic"), spool()),
        (spool(spool_refill=False), spool()),
    ],
)
def test_compatible(a, b):
    assert spools_compatible(a, b)
    assert spools_compatible(b, a)


@pytest.mark.parametrize(
    ("a", "b"),
    [
        (spool(), {"filament_weight": 750, "diameter": 1.75}),
        (spool(), {"filament_weight": 1000, "diameter": 2.85}),
        (spool(spool_refill=True), spool()),
        (spool(container_material="refill"), spool(container_material="plastic")),
        (spool(gtin="5903175652225"), spool(gtin="5905991403760")),
        (spool(gtin="111", ean="222"), spool(gtin="333", ean="444")),
        (spool(article_number="80446"), spool(article_number="81309")),
        # A shared barcode doesn't override a different article number, and vice versa.
        (spool(gtin="111", article_number="A"), spool(gtin="111", article_number="B")),
        (spool(gtin="111", article_number="A"), spool(gtin="222", article_number="A")),
    ],
)
def test_incompatible(a, b):
    assert not spools_compatible(a, b)
    assert not spools_compatible(b, a)


# --------------------------------------------------------------------------- #
# pair_sizes
# --------------------------------------------------------------------------- #
def test_pass_1_shared_barcode_beats_an_earlier_compatible_target():
    target = [spool(), spool(ean="111")]
    assert pair_sizes(target, [spool(gtin="111")]) == [(0, 1)]


def test_pass_1_runs_for_every_source_spool_before_pass_3():
    # Source spool 0 would take target 0 in pass 3, but source spool 1 claims it by
    # barcode first, so spool 0 moves on to the next free compatible target.
    target = [spool(gtin="111"), spool()]
    source = [spool(), spool(gtin="111")]
    assert pair_sizes(target, source) == [(0, 1), (1, 0)]


def test_pass_1_beats_pass_2():
    # Compatible with both; the shared barcode wins over the shared article number.
    target = [spool(article_number="A"), spool(gtin="111")]
    assert pair_sizes(target, [spool(gtin="111", article_number="A")]) == [(0, 1)]


def test_pass_2_same_article_beats_an_earlier_compatible_target():
    target = [spool(), spool(article_number="80446")]
    assert pair_sizes(target, [spool(article_number="80446")]) == [(0, 1)]


def test_pass_2_runs_for_every_source_spool_before_pass_3():
    target = [spool(article_number="A"), spool()]
    source = [spool(), spool(article_number="A")]
    assert pair_sizes(target, source) == [(0, 1), (1, 0)]


def test_pass_3_takes_the_first_free_compatible_target_in_order():
    target = [spool(container_material="refill"), spool(), spool()]
    source = [spool(), spool()]
    assert pair_sizes(target, source) == [(0, 1), (1, 2)]


def test_pass_4_reuses_a_paired_target():
    # Two compatible source spools and only one target: both collapse onto it.
    target = [spool()]
    source = [spool(article_number="A"), spool()]
    assert pair_sizes(target, source) == [(0, 0), (1, 0)]


def test_pass_4_only_after_every_free_target_is_tried():
    target = [spool(), spool(gtin="111")]
    source = [spool(), spool(), spool()]
    assert pair_sizes(target, source) == [(0, 0), (1, 1), (2, 0)]


def test_unpaired_and_non_dict_entries():
    target = [spool(), "junk"]
    source = [{"filament_weight": 250, "diameter": 1.75}, "junk", spool(spool_refill=True)]
    assert pair_sizes(target, source) == [(0, None), (1, None), (2, None)]
    assert pair_sizes([], [spool()]) == [(0, None)]
    assert pair_sizes([spool()], []) == []


def test_conflicting_barcodes_never_pair():
    # Regression: not in any pass, not even pass 4 against an already-paired target.
    target = [spool(gtin="5903175652225")]
    source = [spool(gtin="5903175652225"), spool(gtin="5905991403760")]
    assert pair_sizes(target, source) == [(0, 0), (1, None)]
    merged = merge_sizes(target, source)
    assert [s["gtin"] for s in merged] == ["5903175652225", "5905991403760"]


def test_spectrum_refill_and_regular_spool():
    # data/spectrum/PLA/pla_silk/aluminum_silver -> aluminium_silver (upstream 02a52eaa43).
    target = [spool(uuid="t")]
    source = [
        spool(spool_refill=True, container_material="refill", ean="5905991403760"),
        spool(ean="5903175652225"),
    ]
    assert pair_sizes(target, source) == [(0, None), (1, 0)]


# --------------------------------------------------------------------------- #
# merge_sizes
# --------------------------------------------------------------------------- #
def test_merge_sizes_fills_gaps_in_the_partner_and_existing_wins():
    existing = [spool(uuid="keep", empty_spool_weight=250, purchase_links=[], gtin="")]
    new = [
        spool(
            uuid="gone",
            moved_from=["older"],
            empty_spool_weight=180,
            purchase_links=[{"store_id": "s", "url": "https://example.com/p"}],
            gtin="5903175652225",
            article_number="80446",
        )
    ]
    merged = merge_sizes(existing, new)
    assert merged == [
        spool(
            uuid="keep",
            empty_spool_weight=250,
            purchase_links=[{"store_id": "s", "url": "https://example.com/p"}],
            gtin="5903175652225",
            article_number="80446",
        )
    ]


def test_merge_sizes_never_copies_identity_into_an_empty_slot():
    merged = merge_sizes([spool(uuid="")], [spool(uuid="gone", moved_from=["older"])])
    assert merged == [spool(uuid="")]


def test_merge_sizes_appends_unpaired_spools_as_is_in_source_order():
    existing = [spool(uuid="a"), {"filament_weight": 250, "diameter": 1.75, "uuid": "b"}]
    new = [
        spool(uuid="r2", spool_refill=True),
        {"filament_weight": 250, "diameter": 1.75, "gtin": "1"},
        {"filament_weight": 3000, "diameter": 1.75, "uuid": "big"},
    ]
    merged = merge_sizes(existing, new)
    assert [s.get("uuid") for s in merged] == ["a", "b", "r2", "big"]
    assert merged[1]["gtin"] == "1"
    assert merged[2] == new[0]


def test_merge_sizes_appends_a_pass_4_spool_that_no_longer_fits():
    # Both pair with the bare target in pass 4. The first fills gtin 111, after which
    # gtin 222 is a different product: it is appended, not folded in.
    pairs = pair_sizes([spool(uuid="t")], [spool(gtin="111"), spool(gtin="222", note="x")])
    assert pairs == [(0, 0), (1, 0)]
    merged = merge_sizes([spool(uuid="t")], [spool(gtin="111"), spool(gtin="222", note="x")], pairs)
    assert merged == [spool(uuid="t", gtin="111"), spool(gtin="222", note="x")]
    assert pairs == [(0, 0), (1, None)]


def test_merge_sizes_still_folds_pass_4_spools_that_fit():
    merged = merge_sizes([spool(uuid="t")], [spool(gtin="111"), spool(note="x")])
    assert merged == [spool(uuid="t", gtin="111", note="x")]


def test_merge_sizes_does_not_mutate_its_inputs():
    existing = [spool(uuid="t")]
    new = [spool(gtin="111"), spool(spool_refill=True)]
    snapshot = json.dumps([existing, new])
    merge_sizes(existing, new)
    assert json.dumps([existing, new]) == snapshot


def test_merge_sizes_spectrum():
    regular_link = [{"store_id": "spectrum", "url": "https://example.com/regular"}]
    refill = spool(
        uuid="refill",
        spool_refill=True,
        container_material="refill",
        ean="5905991403760",
        article_number="81309",
        purchase_links=[{"store_id": "spectrum", "url": "https://example.com/refill"}],
    )
    regular = spool(
        uuid="regular", ean="5903175652225", article_number="80446", purchase_links=regular_link
    )
    merged = merge_sizes([spool(uuid="t")], [refill, regular])
    assert merged == [
        spool(uuid="t", ean="5903175652225", article_number="80446", purchase_links=regular_link),
        refill,
    ]


# --------------------------------------------------------------------------- #
# merge_trees
# --------------------------------------------------------------------------- #
def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def _read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_merge_trees_records_the_pairing_it_used(tmp_path):
    target, source = tmp_path / "target", tmp_path / "source"
    _write(target / "a" / "sizes.json", [spool(uuid="t")])
    _write(source / "a" / "sizes.json", [spool(spool_refill=True), spool(gtin="1")])
    _write(source / "b" / "sizes.json", [spool()])  # copied whole: nothing paired

    size_pairs: dict = {}
    actions = merge_trees(target, source, size_pairs=size_pairs)

    assert size_pairs == {Path("a/sizes.json"): [(0, None), (1, 0)]}
    assert "Merged: a/sizes.json" in actions
    assert "Copied: b/sizes.json" in actions
    assert _read(target / "a" / "sizes.json") == [
        spool(uuid="t", gtin="1"),
        spool(spool_refill=True),
    ]


def test_merge_trees_dry_run_writes_nothing(tmp_path):
    target, source = tmp_path / "target", tmp_path / "source"
    _write(target / "sizes.json", [spool(uuid="t")])
    _write(source / "sizes.json", [spool(gtin="1")])

    assert merge_trees(target, source, dry_run=True) == ["Would merge: sizes.json"]
    assert _read(target / "sizes.json") == [spool(uuid="t")]


# --------------------------------------------------------------------------- #
# merge_data end to end: the Spectrum Aluminum/Aluminium Silver case
# --------------------------------------------------------------------------- #
BRAND = "56b51e8a-6b26-4b56-ae46-6c985a723ae5"
MATERIAL = "3bd1bc05-082b-402f-90a7-299644a68d44"
FILAMENT = "e60485bb-486f-4072-8cb5-28e636ec98e3"
STORE = "f2916920-2f6d-4472-89af-67aeba310e45"
KEEP_VARIANT = "1a1e7651-125e-41df-b967-7cd5b1fd381b"
KEEP_SPOOL = "c9521e72-da9e-4282-85a8-effe9d613591"
GONE_VARIANT = "5d65d84c-830a-4a8f-afe6-b8fbce4f7cb0"
GONE_REFILL = "2ad738f7-bb43-4acd-9d74-f20d380f93b9"
GONE_REGULAR = "6c68c0ea-2928-4a52-ae1b-c2febe139bf7"

REFILL_LINK = [{"store_id": "spectrum", "url": "https://shop.example.com/refill-aluminium-silver"}]
REGULAR_LINK = [{"store_id": "spectrum", "url": "https://shop.example.com/silk-aluminium-silver"}]
GONE_SPOOLS = [
    spool(
        uuid=GONE_REFILL,
        spool_refill=True,
        container_material="refill",
        ean="5905991403760",
        article_number="81309",
        purchase_links=REFILL_LINK,
    ),
    spool(
        uuid=GONE_REGULAR,
        ean="5903175652225",
        article_number="80446",
        purchase_links=REGULAR_LINK,
    ),
]


def _png(size: int = 200) -> bytes:
    """A blank square RGB PNG (logos are required and must be real images)."""

    def chunk(kind: bytes, payload: bytes) -> bytes:
        body = kind + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body))

    rows = b"".join(b"\x00" + b"\xff" * 3 * size for _ in range(size))
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


def _spectrum_tree(root: Path) -> Path:
    """The pre-02a52eaa43 shape of data/spectrum/PLA/pla_silk, trimmed to what matters."""
    brand = root / "data" / "spectrum"
    _write(
        brand / "brand.json",
        {
            "uuid": BRAND,
            "id": "spectrum",
            "name": "Spectrum",
            "website": "https://spectrumfilaments.com/",
            "logo": "logo.png",
            "origin": "PL",
        },
    )
    (brand / "logo.png").write_bytes(_png())
    _write(brand / "PLA" / "material.json", {"uuid": MATERIAL, "material": "PLA"})
    filament = brand / "PLA" / "pla_silk"
    _write(
        filament / "filament.json",
        {
            "uuid": FILAMENT,
            "id": "pla_silk",
            "name": "PLA SILK",
            "density": 1.22,
            "diameter_tolerance": 0.02,
        },
    )
    for slug, name, uuid, sizes in (
        ("aluminium_silver", "Aluminium Silver", KEEP_VARIANT, [spool(uuid=KEEP_SPOOL)]),
        ("aluminum_silver", "Aluminum Silver", GONE_VARIANT, GONE_SPOOLS),
    ):
        _write(
            filament / slug / "variant.json",
            {
                "uuid": uuid,
                "id": slug,
                "name": name,
                "color_hex": "#C9D0D4",
                "traits": {"silk": True},
            },
        )
        _write(filament / slug / "sizes.json", sizes)

    store = root / "stores" / "spectrum"
    _write(
        store / "store.json",
        {
            "uuid": STORE,
            "id": "spectrum",
            "name": "Spectrum",
            "storefront_url": "https://shop.example.com/",
            "logo": "logo.png",
            "ships_from": ["PL"],
            "ships_to": ["EU"],
        },
    )
    (store / "logo.png").write_bytes(_png())
    return filament


def test_merge_data_keeps_every_spool_of_the_spectrum_merge(tmp_path, capsys):
    root = tmp_path / "repo"
    filament = _spectrum_tree(root)
    base = tmp_path / "base"
    shutil.copytree(root, base)

    result = MergeDataScript(project_root=root).run(
        argparse.Namespace(
            source="data/spectrum/PLA/pla_silk/aluminum_silver",
            target="data/spectrum/PLA/pla_silk/aluminium_silver",
            delete_source=True,
            dry_run=False,
        )
    )

    assert result.success, result.data
    assert result.data["source_deleted"]
    assert not (filament / "aluminum_silver").exists()
    keep = filament / "aluminium_silver"
    assert _read(keep / "variant.json")["moved_from"] == [GONE_VARIANT]
    assert _read(keep / "sizes.json") == [
        # The regular spool's data lands on its partner, which takes over its identity.
        spool(
            uuid=KEEP_SPOOL,
            ean="5903175652225",
            article_number="80446",
            purchase_links=REGULAR_LINK,
            moved_from=[GONE_REGULAR],
        ),
        # The refill spool has no partner: it moves across whole, keeping its uuid.
        GONE_SPOOLS[0],
    ]

    # `ofd uuid continuity`: every UUID of the base still resolves.
    data, stores = root / "data", root / "stores"
    head = list(iter_entities(data, stores))
    assert find_lost_uuids(iter_entities(base / "data", base / "stores"), head) == []
    # `ofd uuid check`: nothing duplicated, self-redirected or colliding with a live uuid.
    capsys.readouterr()
    args = argparse.Namespace(
        data_dir=str(data), stores_dir=str(stores), json=True, allow_missing_uuids=False
    )
    assert run_check(args) == 0, capsys.readouterr().out


def test_style_data_folder_merge_records_moved_from(tmp_path):
    """fix_folder_names merges a hyphenated folder into its underscore twin; the
    merged-away variant and spool UUIDs must land in moved_from, not vanish."""
    from ofd.scripts.style_data import fix_folder_names

    filament = tmp_path / "data" / "acme" / "PLA" / "pla"
    target = filament / "silk_white"
    source = filament / "silk-white"
    for folder in (target, source):
        folder.mkdir(parents=True)
    t_variant, t_spool = (
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
    )
    s_variant, s_spool = (
        "33333333-3333-4333-8333-333333333333",
        "44444444-4444-4444-8444-444444444444",
    )
    (target / "variant.json").write_text(
        json.dumps({"uuid": t_variant, "id": "silk_white", "name": "Silk White"})
    )
    (target / "sizes.json").write_text(
        json.dumps([{"uuid": t_spool, "filament_weight": 1000, "diameter": 1.75}])
    )
    (source / "variant.json").write_text(
        json.dumps({"uuid": s_variant, "id": "silk-white", "name": "Silk White"})
    )
    (source / "sizes.json").write_text(
        json.dumps([{"uuid": s_spool, "filament_weight": 1000, "diameter": 1.75, "gtin": "123"}])
    )

    fix_folder_names(tmp_path / "data", dry_run=False)

    assert not source.exists()
    variant = json.loads((target / "variant.json").read_text())
    sizes = json.loads((target / "sizes.json").read_text())
    assert variant["moved_from"] == [s_variant]
    assert sizes == [
        {
            "uuid": t_spool,
            "moved_from": [s_spool],
            "filament_weight": 1000,
            "diameter": 1.75,
            "gtin": "123",
        }
    ]
