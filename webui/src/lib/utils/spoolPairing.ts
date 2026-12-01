/**
 * Which spool rows (`sizes.json` entries) describe the same spool.
 *
 * Mirrors `spools_compatible` and `pair_sizes` in ofd/merge.py, which `merge_data`,
 * `deduplicate_data` and `record_moved_from` use. Keep the two in step: if they diverge,
 * a UUID carried or redirected here lands on a different spool than the Python side
 * would put it on.
 */

type Spool = Record<string, unknown>;

interface SpoolIdentity {
	/** `(filament_weight, diameter)`, a missing value as null. */
	base: string;
	refill: boolean;
	/** The non-empty, trimmed `gtin` and `ean`. */
	barcodes: Set<string>;
	/** The trimmed `article_number`, or null when there is none. */
	article: string | null;
}

const trimmed = (value: unknown): string | null =>
	typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * A gtin/ean value for comparison. GTIN-12 (UPC-A), GTIN-13 and GTIN-14 spellings of one
 * code differ only in leading zeros, so all-digit codes are compared without them.
 */
function barcode(value: unknown): string | null {
	const code = trimmed(value);
	if (code !== null && /^\d+$/.test(code)) return code.replace(/^0+/, '') || '0';
	return code;
}

function identityOf(spool: Spool): SpoolIdentity {
	return {
		base: JSON.stringify([spool.filament_weight ?? null, spool.diameter ?? null]),
		refill: spool.spool_refill === true || spool.container_material === 'refill',
		barcodes: new Set(
			[spool.gtin, spool.ean].map(barcode).filter((code): code is string => code !== null)
		),
		article: trimmed(spool.article_number)
	};
}

function shareBarcode(a: SpoolIdentity, b: SpoolIdentity): boolean {
	return [...a.barcodes].some((code) => b.barcodes.has(code));
}

function compatible(a: SpoolIdentity, b: SpoolIdentity): boolean {
	if (a.base !== b.base || a.refill !== b.refill) return false;
	if (a.barcodes.size > 0 && b.barcodes.size > 0 && !shareBarcode(a, b)) return false;
	if (a.article !== null && b.article !== null && a.article !== b.article) return false;
	return true;
}

/**
 * True when two spool rows can describe the same spool: same weight, diameter and
 * refill-ness (`spool_refill: true` or `container_material: "refill"`), and nothing that
 * says otherwise (barcodes that share none, or different article numbers).
 */
export function spoolsCompatible(a: Spool, b: Spool): boolean {
	return compatible(identityOf(a), identityOf(b));
}

/**
 * Pair `source` spools onto `target` spools: for each source spool (by index), the index of
 * its target spool, or -1 when it has none.
 *
 * Passes, each walking the still-unpaired source spools in order and taking the first
 * qualifying target spool in target order:
 *  1. compatible and sharing a barcode, target not yet paired;
 *  2. compatible and with the same article number (both have one), target not yet paired;
 *  3. compatible, target not yet paired;
 *  4. compatible, target may already be paired (skipped with `reuse: false`).
 *
 * `reuse: false` keeps the pairing one-to-one, for carrying an identity that two spools
 * must never share.
 */
export function pairSpools(
	source: Spool[],
	target: Spool[],
	{ reuse = true }: { reuse?: boolean } = {}
): number[] {
	const from = source.map(identityOf);
	const to = target.map(identityOf);
	const pairs = from.map(() => -1);
	const taken = new Set<number>();
	const passes: { qualifies: (a: SpoolIdentity, b: SpoolIdentity) => boolean; reuse: boolean }[] = [
		{ qualifies: shareBarcode, reuse: false },
		{ qualifies: (a, b) => a.article !== null && a.article === b.article, reuse: false },
		{ qualifies: () => true, reuse: false }
	];
	if (reuse) passes.push({ qualifies: () => true, reuse: true });
	for (const pass of passes) {
		from.forEach((spool, i) => {
			if (pairs[i] !== -1) return;
			const j = to.findIndex(
				(other, k) =>
					(pass.reuse || !taken.has(k)) && compatible(spool, other) && pass.qualifies(spool, other)
			);
			if (j === -1) return;
			pairs[i] = j;
			taken.add(j);
		});
	}
	return pairs;
}
