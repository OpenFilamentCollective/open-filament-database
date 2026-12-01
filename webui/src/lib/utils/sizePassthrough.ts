/**
 * Fields of an existing spool, and of its purchase links, that the variant form doesn't edit.
 *
 * The form rebuilds every spool from the handful of fields it shows. Anything else on a
 * spool was deleted from sizes.json whenever the variant was saved, even when the spool
 * itself was never touched. That includes the deprecated `spool_refill` (#929 lost
 * `spool_refill: false` this way), `ean`, the container dimensions, the barcode/NFC/QR
 * identifiers, a link's `ships_from`/`ships_to`/`affiliate`, and any field the schema
 * gains later. These helpers set those fields aside when the form loads a spool and put
 * them back when it submits.
 */

/** Size fields the variant form edits itself (`SizeWithId` in VariantForm.svelte). */
const FORM_SIZE_FIELDS = new Set([
	'uuid',
	'moved_from',
	'filament_weight',
	'diameter',
	'empty_spool_weight',
	'spool_core_diameter',
	'gtin',
	'article_number',
	'discontinued',
	'container_material',
	'container_details',
	'purchase_links'
]);

/** Purchase-link fields the variant form edits itself. */
const FORM_LINK_FIELDS = new Set(['store_id', 'url']);

/**
 * Identity fields the cloud dataset adds to sizes and links. They are stripped when the
 * variant is loaded; this is a second guard so they can never be written back.
 */
const SYNTHETIC_FIELDS = new Set(['id', 'variant_id', 'size_id']);

function pickUnmanaged(entry: unknown, managed: Set<string>): Record<string, unknown> {
	const extra: Record<string, unknown> = {};
	if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return extra;
	for (const [key, value] of Object.entries(entry)) {
		if (managed.has(key) || SYNTHETIC_FIELDS.has(key) || value === undefined) continue;
		// A deep copy, so editing the form can never reach back into the loaded entity
		// (which may be a reactive proxy, hence JSON rather than structuredClone).
		extra[key] = JSON.parse(JSON.stringify(value));
	}
	return extra;
}

/** The fields of a loaded spool that the form doesn't edit. */
export function unmanagedSizeFields(size: unknown): Record<string, unknown> {
	return pickUnmanaged(size, FORM_SIZE_FIELDS);
}

/** The fields of a loaded purchase link that the form doesn't edit. */
export function unmanagedLinkFields(link: unknown): Record<string, unknown> {
	return pickUnmanaged(link, FORM_LINK_FIELDS);
}

/**
 * The set-aside fields to write back onto a submitted spool.
 *
 * `spool_refill` is the deprecated twin of `container_material: 'refill'`, so it only
 * goes back while it still agrees with the container material being submitted:
 * changing one in the form must not leave the other contradicting it.
 */
export function restoreSizeFields(
	extra: Record<string, unknown> | undefined,
	containerMaterial: string | undefined
): Record<string, unknown> {
	const restored = { ...(extra ?? {}) };
	if (
		'spool_refill' in restored &&
		(restored.spool_refill === true) !== (containerMaterial === 'refill')
	) {
		delete restored.spool_refill;
	}
	return restored;
}

/**
 * The set-aside fields to write back onto a submitted purchase link. A link can carry its
 * own deprecated `spool_refill` (local data isn't migrated), so it gets the same rule.
 */
export const restoreLinkFields = restoreSizeFields;
