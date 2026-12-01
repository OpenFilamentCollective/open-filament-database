"""
OFD Merge Utilities.

Shared functions for merging filament data directories. Used by the
merge_data, deduplicate_data, style_data and import_openprinttag scripts.

Merge strategy: existing data always wins. New data only fills gaps
(missing keys, empty strings, empty lists).

sizes.json arrays are merged spool by spool. :func:`pair_sizes` pairs each new
spool with the existing spool it describes (:func:`spools_compatible` says when
two spools can be the same one). A paired spool only fills gaps in its partner;
its ``uuid`` and ``moved_from`` are never copied. An unpaired spool is appended
as-is and keeps its own ``uuid``. :func:`ofd.uuids.record_moved_from` uses the
same pairing to redirect a merged-away spool's uuid to the spool it was merged
into, so callers pass it the pairing :func:`merge_trees` recorded.

The web editor implements the same pairing rule in
``webui/src/lib/utils/spoolPairing.ts``. Keep the two in lockstep.

Safety guarantees:
- merge_trees() raises ValueError if source and target paths overlap
  (same path, or one is a parent of the other).
- Unreadable JSON files are skipped with a "Skipped (unreadable)" action
  rather than writing null to the target.
- Callers should check merge_has_errors() before deleting the source
  directory to avoid data loss from partial merges.
"""

import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

# (source index, target index or None): one entry per source spool, in source order.
SizePair = tuple[int, int | None]

# Canonical identity fields. A merge never copies these from one spool onto
# another; ofd.uuids.record_moved_from records the merged-away identity instead.
_IDENTITY_FIELDS = ("uuid", "moved_from")


def load_json(path: Path) -> Any | None:
    """Load JSON with error handling."""
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return None


def save_json(path: Path, data: Any) -> None:
    """Save JSON with consistent 2-space formatting."""
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


def merge_dicts(existing: dict, new: dict) -> dict:
    """Merge new dict into existing, only filling gaps.

    A gap is a key that is missing, None, an empty string, or an empty list
    in the existing dict. Existing values are never overwritten.
    """
    result = existing.copy()
    for key, value in new.items():
        existing_value = result.get(key)
        if existing_value is None or existing_value == "" or existing_value == []:
            result[key] = value
    return result


# --- Spool identity and pairing -------------------------------------------------


class _SpoolIdentity(NamedTuple):
    base: tuple  # (filament_weight, diameter)
    refill: bool
    barcodes: frozenset[str]  # gtin / ean values
    article: str | None


def _nonblank(value: Any) -> str | None:
    """A string value stripped of whitespace, or None when it is not a non-blank string."""
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


def _barcode(value: Any) -> str | None:
    """A gtin/ean value normalized for comparison.

    GTIN-12 (UPC-A), GTIN-13 and GTIN-14 spellings of one code differ only in
    leading zeros, so all-digit codes are compared without them.
    """
    code = _nonblank(value)
    if code is not None and code.isdigit():
        return code.lstrip("0") or "0"
    return code


def _spool_identity(size: dict) -> _SpoolIdentity:
    barcodes = (_barcode(size.get(field)) for field in ("gtin", "ean"))
    return _SpoolIdentity(
        base=(size.get("filament_weight"), size.get("diameter")),
        refill=size.get("spool_refill") is True or size.get("container_material") == "refill",
        barcodes=frozenset(code for code in barcodes if code),
        article=_nonblank(size.get("article_number")),
    )


def _compatible(a: _SpoolIdentity, b: _SpoolIdentity) -> bool:
    return (
        a.base == b.base
        and a.refill == b.refill
        and not (a.barcodes and b.barcodes and not a.barcodes & b.barcodes)
        and not (a.article is not None and b.article is not None and a.article != b.article)
    )


def spools_compatible(a: dict, b: dict) -> bool:
    """True when two spool rows can describe the same spool.

    They must share ``(filament_weight, diameter)`` and agree on being a refill
    (``spool_refill: true`` or ``container_material: "refill"``). When both carry
    barcodes (``gtin`` / ``ean``), at least one must match, and when both carry an
    ``article_number``, it must be the same. Blank values count as absent.
    """
    return _compatible(_spool_identity(a), _spool_identity(b))


def _shares_barcode(a: _SpoolIdentity, b: _SpoolIdentity) -> bool:
    return bool(a.barcodes & b.barcodes)


def _same_article(a: _SpoolIdentity, b: _SpoolIdentity) -> bool:
    return a.article is not None and a.article == b.article


def _any(a: _SpoolIdentity, b: _SpoolIdentity) -> bool:
    return True


# (extra condition, may the target already be paired), tried in this order.
_PAIRING_PASSES: tuple[tuple[Callable[[_SpoolIdentity, _SpoolIdentity], bool], bool], ...] = (
    (_shares_barcode, False),
    (_same_article, False),
    (_any, False),
    (_any, True),
)


def pair_sizes(target: list, source: list) -> list[SizePair]:
    """Pair each ``source`` spool with the ``target`` spool it describes.

    Deterministic, in four passes. Each pass walks the still-unpaired source spools
    in order and takes the first qualifying target spool in target order:

    1. compatible and sharing a barcode, target not yet paired;
    2. compatible and with the same article number, target not yet paired;
    3. compatible, target not yet paired;
    4. compatible, target may already be paired.

    Returns one ``(source_index, target_index)`` per source entry, in source order,
    with ``None`` for a spool left unpaired. Non-dict entries never pair.
    """
    targets = [(index, _spool_identity(t)) for index, t in enumerate(target) if isinstance(t, dict)]
    sources = [(index, _spool_identity(s)) for index, s in enumerate(source) if isinstance(s, dict)]

    partner: dict[int, int] = {}
    taken: set[int] = set()
    for qualifies, reuse in _PAIRING_PASSES:
        for source_index, source_id in sources:
            if source_index in partner:
                continue
            for target_index, target_id in targets:
                if not reuse and target_index in taken:
                    continue
                if _compatible(source_id, target_id) and qualifies(source_id, target_id):
                    partner[source_index] = target_index
                    taken.add(target_index)
                    break
    return [(index, partner.get(index)) for index in range(len(source))]


def merge_sizes(existing: list, new: list, pairs: list[SizePair] | None = None) -> list:
    """Merge a new sizes array into an existing one.

    Spools are paired with :func:`pair_sizes` (or ``pairs``, when the caller already
    computed it for these two lists). A paired new spool fills gaps in its existing
    partner (existing values win; ``uuid`` and ``moved_from`` are never copied). An
    unpaired new spool is appended as-is, keeping its own ``uuid``. Existing spools
    keep their order and index; new ones are appended in source order.

    Several new spools can share one partner (the last pairing pass). Each is checked
    against the partner as filled so far: one that no longer fits (say a bare spool
    took GTIN 111 from the first, and the second has GTIN 222) is appended instead,
    and ``pairs`` is updated in place so :func:`ofd.uuids.record_moved_from` keeps its
    uuid live rather than redirecting it.
    """
    if pairs is None:
        pairs = pair_sizes(existing, new)
    result = list(existing)
    for n, (source_index, target_index) in enumerate(pairs):
        size = new[source_index]
        if target_index is not None and not spools_compatible(result[target_index], size):
            target_index = None
            pairs[n] = (source_index, None)
        if target_index is None:
            result.append(size)
        else:
            gaps = {k: v for k, v in size.items() if k not in _IDENTITY_FIELDS}
            result[target_index] = merge_dicts(result[target_index], gaps)
    return result


# --- Files and trees ------------------------------------------------------------


def _merge_loaded(target_data: Any, source_data: Any) -> tuple[Any, list[SizePair] | None]:
    """Merge parsed source JSON into parsed target JSON.

    Returns ``(merged, pairs)``. ``pairs`` is the spool pairing for two sizes arrays
    and None otherwise. Mismatched shapes leave the target as it is.
    """
    if isinstance(target_data, dict) and isinstance(source_data, dict):
        return merge_dicts(target_data, source_data), None
    if isinstance(target_data, list) and isinstance(source_data, list):
        pairs = pair_sizes(target_data, source_data)
        return merge_sizes(target_data, source_data, pairs), pairs
    return target_data, None


def merge_json_file(target: Path, source: Path) -> bool:
    """Merge a single JSON file from source into target.

    For dicts: uses merge_dicts (fills gaps only, existing values win).
    For lists: uses merge_sizes (pairs spools, fills gaps, appends the rest).

    Returns True if target was modified. Returns False if source is
    unreadable or no changes were needed.
    """
    source_data = load_json(source)
    if source_data is None:
        return False

    if not target.exists():
        save_json(target, source_data)
        return True

    target_data = load_json(target)
    if target_data is None:
        # Target is corrupt, replace with source
        save_json(target, source_data)
        return True

    merged, _ = _merge_loaded(target_data, source_data)
    if merged != target_data:
        save_json(target, merged)
        return True
    return False


def paths_overlap(a: Path, b: Path) -> bool:
    """Check if two paths are the same or one is a parent of the other."""
    a = a.resolve()
    b = b.resolve()
    return a == b or a in b.parents or b in a.parents


def merge_has_errors(actions: list[str]) -> bool:
    """Check if any merge actions indicate failures (skipped/unreadable files)."""
    return any(a.startswith("Skipped") for a in actions)


def merge_trees(
    target_dir: Path,
    source_dir: Path,
    dry_run: bool = False,
    size_pairs: dict[Path, list[SizePair]] | None = None,
) -> list[str]:
    """Recursively merge source_dir into target_dir.

    - JSON files are merged (dicts fill gaps, sizes arrays pair spools)
    - Non-JSON files (logos, etc.) are copied only if missing in target
    - Directories are created as needed

    When ``size_pairs`` is given, it is filled with the spool pairing used for
    each sizes array that was merged (not copied), keyed by its path relative to
    the two roots. Pass it on to :func:`ofd.uuids.record_moved_from` so merged-away
    spool UUIDs are recorded on exactly the spools they were merged into.

    Returns a list of action descriptions. Entries starting with "Skipped"
    indicate failures; callers should check merge_has_errors() before
    deleting the source.

    Raises ValueError if source and target overlap.
    """
    actions: list[str] = []

    if not source_dir.is_dir():
        return actions

    if paths_overlap(target_dir, source_dir):
        raise ValueError(f"Source and target must not overlap: {source_dir} / {target_dir}")

    for source_path in sorted(source_dir.rglob("*")):
        rel = source_path.relative_to(source_dir)
        target_path = target_dir / rel

        if source_path.is_dir():
            if not target_path.exists():
                if dry_run:
                    actions.append(f"Would create directory: {rel}")
                else:
                    target_path.mkdir(parents=True, exist_ok=True)
                    actions.append(f"Created directory: {rel}")
            continue

        if source_path.suffix == ".json":
            source_data = load_json(source_path)
            if source_data is None:
                actions.append(f"Skipped (unreadable): {rel}")
                continue

            if not target_path.exists():
                if dry_run:
                    actions.append(f"Would copy: {rel}")
                else:
                    target_path.parent.mkdir(parents=True, exist_ok=True)
                    save_json(target_path, source_data)
                    actions.append(f"Copied: {rel}")
                continue

            target_data = load_json(target_path)
            if target_data is None:
                # Target is corrupt: the source replaces it (see merge_json_file).
                merged, pairs = source_data, None
            else:
                merged, pairs = _merge_loaded(target_data, source_data)
            if pairs is not None and size_pairs is not None:
                size_pairs[rel] = pairs
            if merged != target_data:
                if dry_run:
                    actions.append(f"Would merge: {rel}")
                else:
                    save_json(target_path, merged)
                    actions.append(f"Merged: {rel}")
        else:
            # Non-JSON files (logos, etc.) - copy only if missing
            if not target_path.exists():
                if dry_run:
                    actions.append(f"Would copy: {rel}")
                else:
                    target_path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(source_path, target_path)
                    actions.append(f"Copied: {rel}")

    return actions
