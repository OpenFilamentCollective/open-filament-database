/**
 * Tests for the redirect-first delete service.
 *
 * `absorbMovedFrom` is the TS half of a rule CI also enforces in Python
 * (`_absorb_moved_from` in ofd/uuids.py). The cases below mirror
 * tests/test_uuids_resolve.py so the two implementations stay provably aligned —
 * a divergence writes redirects the build can't resolve.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	getFilament: vi.fn(),
	saveFilament: vi.fn(),
	loadVariants: vi.fn(),
	loadFilaments: vi.fn(),
	loadMaterials: vi.fn(),
	getMaterial: vi.fn(),
	saveMaterial: vi.fn(),
	getVariant: vi.fn(),
	saveVariant: vi.fn(),
	deleteEntity: vi.fn()
}));

vi.mock('$lib/services/database', () => ({
	db: {
		getFilament: mocks.getFilament,
		saveFilament: mocks.saveFilament,
		loadVariants: mocks.loadVariants,
		loadFilaments: mocks.loadFilaments,
		loadMaterials: mocks.loadMaterials,
		// Unused by these tests, but the registry references them at module load.
		getStore: vi.fn(),
		saveStore: vi.fn(),
		getBrand: vi.fn(),
		saveBrand: vi.fn(),
		getMaterial: mocks.getMaterial,
		saveMaterial: mocks.saveMaterial,
		getVariant: mocks.getVariant,
		saveVariant: mocks.saveVariant
	}
}));

vi.mock('$lib/services/entityService', () => ({
	deleteEntity: mocks.deleteEntity
}));

import {
	absorbMovedFrom,
	pairSpools,
	redirectAndDelete,
	loadVariantTargets
} from '../redirectService';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';

const SOURCE = {
	type: 'filament' as const,
	path: 'brands/acme/materials/PLA/filaments/gone',
	label: 'Filament',
	name: 'Gone',
	uuid: U1,
	deleteFn: vi.fn(async () => true)
};

const TARGET = {
	path: 'brands/acme/materials/PLA/filaments/keep',
	name: 'Keep',
	href: '/brands/acme/PLA/keep'
};

describe('absorbMovedFrom', () => {
	it('records the source uuid on a target that has none', () => {
		const { movedFrom, added } = absorbMovedFrom({ uuid: U2 }, { uuid: U1 });
		expect(added).toEqual([U1]);
		expect(movedFrom).toEqual([U1]);
	});

	it('flattens chains — the source’s own moved_from comes along', () => {
		const { movedFrom, added } = absorbMovedFrom({ uuid: U3 }, { uuid: U2, moved_from: [U1] });
		expect(new Set(added)).toEqual(new Set([U1, U2]));
		expect(movedFrom).toEqual([U2, U1]);
	});

	it('never records the target’s own uuid (no self-redirect)', () => {
		const { movedFrom, added } = absorbMovedFrom({ uuid: U1 }, { uuid: U1 });
		expect(added).toEqual([]);
		expect(movedFrom).toEqual([]);
	});

	it('dedupes case-insensitively and keeps existing entries as-is', () => {
		const existing = U1.toUpperCase();
		const { movedFrom, added } = absorbMovedFrom(
			{ uuid: U2, moved_from: [existing] },
			{ uuid: U1 }
		);
		expect(added).toEqual([]);
		expect(movedFrom).toEqual([existing]);
	});

	it('normalizes candidates and drops junk', () => {
		const { movedFrom, added } = absorbMovedFrom(
			{ uuid: U3 },
			{ uuid: `  ${U1.toUpperCase()} `, moved_from: ['', '   ', null as any, U2] }
		);
		expect(added).toEqual([U1, U2]);
		expect(movedFrom).toEqual([U1, U2]);
	});

	it('is a no-op when the source has no identity to hand over', () => {
		const { movedFrom, added } = absorbMovedFrom(
			{ uuid: U2, moved_from: [U3] },
			{ uuid: undefined }
		);
		expect(added).toEqual([]);
		expect(movedFrom).toEqual([U3]);
	});
});

describe('redirectAndDelete', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.deleteEntity.mockResolvedValue({
			success: true,
			message: 'Filament marked for deletion'
		});
		// No descendants unless a test says so.
		mocks.loadVariants.mockResolvedValue([]);
		mocks.loadFilaments.mockResolvedValue([]);
		mocks.loadMaterials.mockResolvedValue([]);
	});

	it('deletes without touching any target when none is given', async () => {
		const result = await redirectAndDelete(SOURCE, null);

		expect(mocks.getFilament).not.toHaveBeenCalled();
		expect(mocks.saveFilament).not.toHaveBeenCalled();
		expect(mocks.deleteEntity).toHaveBeenCalledWith(SOURCE.path, 'Filament', SOURCE.deleteFn);
		expect(result.success).toBe(true);
	});

	it('records the redirect on the target before staging the delete', async () => {
		const order: string[] = [];
		mocks.getFilament.mockResolvedValue({ id: 'keep', uuid: U2, name: 'Keep' });
		mocks.saveFilament.mockImplementation(async () => {
			order.push('save');
			return true;
		});
		mocks.deleteEntity.mockImplementation(async () => {
			order.push('delete');
			return { success: true, message: 'Filament marked for deletion' };
		});

		const result = await redirectAndDelete(SOURCE, TARGET);

		expect(order).toEqual(['save', 'delete']);
		expect(mocks.saveFilament).toHaveBeenCalledWith(
			'acme',
			'PLA',
			'keep',
			expect.objectContaining({ moved_from: [U1] }),
			expect.objectContaining({ uuid: U2 })
		);
		expect(result.recorded).toEqual([U1]);
		expect(result.targetHref).toBe(TARGET.href);
	});

	// Cloud payloads put a UUID in `id` and the repo folder name in `slug`; saving
	// that straight back fails the schema's slug pattern and the folder-name check.
	it('writes repo-form identity, not the cloud UUID', async () => {
		mocks.getFilament.mockResolvedValue({
			id: 'f7f083ca-2320-54a6-afc4-8149e9103b30',
			slug: 'keep',
			uuid: U2,
			name: 'Keep'
		});
		mocks.saveFilament.mockResolvedValue(true);

		await redirectAndDelete(SOURCE, TARGET);

		const [, , , next, prev] = mocks.saveFilament.mock.calls[0];
		expect(next).toMatchObject({ id: 'keep', slug: 'keep', moved_from: [U1] });
		// The original is normalized too, so the staged change is only the redirect.
		expect(prev).toMatchObject({ id: 'keep', slug: 'keep' });
		expect(prev.moved_from).toBeUndefined();
	});

	it('falls back to the path segment when the entity has no slug', async () => {
		mocks.getFilament.mockResolvedValue({ id: 'some-uuid', uuid: U2, name: 'Keep' });
		mocks.saveFilament.mockResolvedValue(true);

		await redirectAndDelete(SOURCE, TARGET);

		expect(mocks.saveFilament.mock.calls[0][3]).toMatchObject({ id: 'keep', slug: 'keep' });
	});

	it('keys a material by its type rather than a slug', async () => {
		mocks.getMaterial.mockResolvedValue({ id: 'd25f2df6-cloud-uuid', slug: 'PLA', uuid: U2 });
		mocks.saveMaterial.mockResolvedValue(true);

		const result = await redirectAndDelete(
			{ ...SOURCE, type: 'material', path: 'brands/acme/materials/PETG', label: 'Material' },
			{ path: 'brands/acme/materials/PLA', name: 'PLA', href: '/brands/acme/PLA' }
		);

		expect(mocks.saveMaterial).toHaveBeenCalledWith(
			'acme',
			'PLA',
			expect.objectContaining({ id: 'PLA', materialType: 'PLA', moved_from: [U1] }),
			expect.objectContaining({ id: 'PLA', materialType: 'PLA' })
		);
		expect(result.success).toBe(true);
	});

	it('skips the save when the redirect adds nothing, but still deletes', async () => {
		mocks.getFilament.mockResolvedValue({ id: 'keep', uuid: U2, moved_from: [U1] });

		const result = await redirectAndDelete(SOURCE, TARGET);

		expect(mocks.saveFilament).not.toHaveBeenCalled();
		expect(mocks.deleteEntity).toHaveBeenCalled();
		expect(result.recorded).toEqual([]);
	});

	it('does not delete when recording the redirect fails', async () => {
		mocks.getFilament.mockResolvedValue({ id: 'keep', uuid: U2 });
		mocks.saveFilament.mockResolvedValue(false);

		const result = await redirectAndDelete(SOURCE, TARGET);

		expect(result.success).toBe(false);
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});

	it('does not delete when the replacement no longer resolves', async () => {
		mocks.getFilament.mockResolvedValue(null);

		const result = await redirectAndDelete(SOURCE, TARGET);

		expect(result.success).toBe(false);
		expect(result.message).toMatch(/not found/i);
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});

	it('rejects a cross-type target', async () => {
		const result = await redirectAndDelete(SOURCE, {
			path: 'brands/acme',
			name: 'Acme',
			href: '/brands/acme'
		});

		expect(result.success).toBe(false);
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});

	it('rejects redirecting an entity to itself, whatever the casing', async () => {
		const result = await redirectAndDelete(SOURCE, {
			path: SOURCE.path.toUpperCase(),
			name: 'Gone',
			href: '/brands/acme/PLA/gone'
		});

		expect(result.success).toBe(false);
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});
});

/**
 * Descendants: a delete takes them along, so their UUIDs must be redirected too, paired the
 * way `record_moved_from` (ofd/uuids.py) pairs a merge. #877 lost 97 spool UUIDs without this.
 */
describe('redirectAndDelete: descendants', () => {
	const S = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
	const F = 'brands/acme/materials/PLA/filaments';

	/** An in-memory catalog: brand/material/filament/variant → entity. */
	let catalog: Record<string, any>;
	const childrenOf = (prefix: string) =>
		Object.entries(catalog)
			.filter(
				([key]) => key.startsWith(`${prefix}/`) && !key.slice(prefix.length + 1).includes('/')
			)
			.map(([, entity]) => structuredClone(entity));
	const read = (key: string) => (catalog[key] ? structuredClone(catalog[key]) : null);
	const saved = (fn: typeof mocks.saveVariant) =>
		fn.mock.calls.map((call) => ({ next: call.at(-2), prev: call.at(-1) }));

	beforeEach(() => {
		vi.clearAllMocks();
		catalog = {};
		mocks.getMaterial.mockImplementation(async (b, m) => read(`${b}/${m}`));
		mocks.getFilament.mockImplementation(async (b, m, f) => read(`${b}/${m}/${f}`));
		mocks.getVariant.mockImplementation(async (b, m, f, v) => read(`${b}/${m}/${f}/${v}`));
		mocks.loadMaterials.mockImplementation(async (b) => childrenOf(b));
		mocks.loadFilaments.mockImplementation(async (b, m) => childrenOf(`${b}/${m}`));
		mocks.loadVariants.mockImplementation(async (b, m, f) => childrenOf(`${b}/${m}/${f}`));
		mocks.saveMaterial.mockResolvedValue(true);
		mocks.saveFilament.mockResolvedValue(true);
		mocks.saveVariant.mockResolvedValue(true);
		mocks.deleteEntity.mockResolvedValue({ success: true, message: 'marked for deletion' });
	});

	const variantSource = (slug: string, uuid: string) => ({
		type: 'variant' as const,
		path: `${F}/basic/variants/${slug}`,
		label: 'Variant',
		name: slug,
		uuid,
		deleteFn: vi.fn(async () => true)
	});
	const variantTarget = (slug: string) => ({
		path: `${F}/basic/variants/${slug}`,
		name: slug,
		href: `/brands/acme/PLA/basic/${slug}`
	});

	it('pairs spools by weight and diameter, each with its own partner', async () => {
		catalog['acme/PLA/basic/old'] = {
			id: 'old',
			slug: 'old',
			uuid: S(1),
			sizes: [
				{ uuid: S(11), filament_weight: 1000, diameter: 1.75, moved_from: [S(10)] },
				{ uuid: S(12), filament_weight: 250, diameter: 1.75 }
			]
		};
		catalog['acme/PLA/basic/new'] = {
			id: 'new',
			slug: 'new',
			uuid: S(2),
			sizes: [
				{ uuid: S(21), filament_weight: 250, diameter: 1.75 },
				{ uuid: S(22), filament_weight: 1000, diameter: 1.75 },
				{ uuid: S(23), filament_weight: 1000, diameter: 1.75 }
			]
		};

		const result = await redirectAndDelete(variantSource('old', S(1)), variantTarget('new'));

		expect(result.success).toBe(true);
		expect(mocks.saveVariant).toHaveBeenCalledTimes(1);
		const [{ next, prev }] = saved(mocks.saveVariant);
		expect(next.moved_from).toEqual([S(1)]);
		expect(next.sizes.map((s: any) => s.moved_from)).toEqual([[S(12)], [S(11), S(10)], undefined]);
		// The original is untouched, so the staged change is only the redirects.
		expect(prev.sizes.map((s: any) => s.moved_from)).toEqual([undefined, undefined, undefined]);
		expect(prev.moved_from).toBeUndefined();
		expect(new Set(result.recorded)).toEqual(new Set([S(1), S(10), S(11), S(12)]));
		expect(mocks.deleteEntity).toHaveBeenCalled();
	});

	it('records an unmatched spool on the replacement variant itself', async () => {
		catalog['acme/PLA/basic/old'] = {
			id: 'old',
			uuid: S(1),
			sizes: [{ uuid: S(11), filament_weight: 3000, diameter: 2.85 }]
		};
		catalog['acme/PLA/basic/new'] = {
			id: 'new',
			uuid: S(2),
			sizes: [{ uuid: S(21), filament_weight: 1000, diameter: 1.75 }]
		};

		const result = await redirectAndDelete(variantSource('old', S(1)), variantTarget('new'));

		const [{ next }] = saved(mocks.saveVariant);
		expect(next.moved_from).toEqual([S(1), S(11)]);
		expect(next.sizes[0].moved_from).toBeUndefined();
		expect(result.recorded).toEqual([S(1), S(11)]);
	});

	it('carries a filament’s variants and their spools', async () => {
		catalog['acme/PLA/gone'] = { id: 'gone', slug: 'gone', uuid: S(1) };
		catalog['acme/PLA/gone/red'] = {
			id: 'red',
			slug: 'red',
			uuid: S(3),
			sizes: [
				{ uuid: S(31), filament_weight: 1000, diameter: 1.75 },
				{ uuid: S(32), filament_weight: 500, diameter: 1.75 }
			]
		};
		catalog['acme/PLA/gone/blue'] = {
			id: 'blue',
			slug: 'blue',
			uuid: S(4),
			moved_from: [S(40)],
			sizes: [{ uuid: S(41), filament_weight: 1000, diameter: 1.75 }]
		};
		catalog['acme/PLA/keep'] = { id: 'keep', slug: 'keep', uuid: S(2) };
		catalog['acme/PLA/keep/red'] = {
			id: 'red',
			slug: 'red',
			uuid: S(5),
			sizes: [{ uuid: S(51), filament_weight: 1000, diameter: 1.75 }]
		};
		catalog['acme/PLA/keep/green'] = { id: 'green', slug: 'green', uuid: S(6), sizes: [] };

		const result = await redirectAndDelete({ ...SOURCE, uuid: S(1) }, TARGET);

		expect(result.success).toBe(true);
		// The filament: its own former identity, plus Blue (no Blue under Keep) and Blue's spool.
		expect(mocks.saveFilament).toHaveBeenCalledTimes(1);
		expect(saved(mocks.saveFilament)[0].next.moved_from).toEqual([S(1), S(4), S(40), S(41)]);
		// Red pairs with Red: its UUID on Red, its 1 kg spool on Red's 1 kg spool, the 500 g
		// spool (no match) on Red itself.
		expect(mocks.saveVariant).toHaveBeenCalledTimes(1);
		expect(mocks.saveVariant.mock.calls[0].slice(0, 4)).toEqual(['acme', 'PLA', 'keep', 'red']);
		const red = saved(mocks.saveVariant)[0].next;
		expect(red.moved_from).toEqual([S(3), S(32)]);
		expect(red.sizes[0].moved_from).toEqual([S(31)]);
		// Green had nothing to take, so it isn't saved; every UUID is accounted for.
		expect(new Set(result.recorded)).toEqual(
			new Set([S(1), S(3), S(31), S(32), S(4), S(40), S(41)])
		);
		expect(mocks.deleteEntity).toHaveBeenCalledTimes(1);
	});

	it('walks a material the same way, down to the spools', async () => {
		catalog['acme/PETG'] = { id: 'PETG', materialType: 'PETG', uuid: S(1) };
		catalog['acme/PETG/basic'] = { id: 'basic', slug: 'basic', uuid: S(3) };
		catalog['acme/PETG/basic/red'] = {
			id: 'red',
			slug: 'red',
			uuid: S(4),
			sizes: [{ uuid: S(41), filament_weight: 1000, diameter: 1.75 }]
		};
		catalog['acme/PETG/silk'] = { id: 'silk', slug: 'silk', uuid: S(5) };
		catalog['acme/PETG/silk/gold'] = {
			id: 'gold',
			slug: 'gold',
			uuid: S(6),
			sizes: [{ uuid: S(61), filament_weight: 1000, diameter: 1.75 }]
		};
		catalog['acme/PLA'] = { id: 'PLA', materialType: 'PLA', uuid: S(2) };
		catalog['acme/PLA/basic'] = { id: 'basic', slug: 'basic', uuid: S(7) };
		catalog['acme/PLA/basic/red'] = { id: 'red', slug: 'red', uuid: S(8), sizes: [] };

		const result = await redirectAndDelete(
			{
				...SOURCE,
				type: 'material',
				path: 'brands/acme/materials/PETG',
				label: 'Material',
				uuid: S(1)
			},
			{ path: 'brands/acme/materials/PLA', name: 'PLA', href: '/brands/acme/PLA' }
		);

		expect(result.success).toBe(true);
		// Silk has no partner under PLA: it and everything in it land on PLA itself.
		expect(saved(mocks.saveMaterial)[0].next.moved_from).toEqual([S(1), S(5), S(6), S(61)]);
		expect(saved(mocks.saveFilament)[0].next.moved_from).toEqual([S(3)]);
		// Red's spool has no partner on PLA's Red, so it lands on Red.
		expect(saved(mocks.saveVariant)[0].next.moved_from).toEqual([S(4), S(41)]);
	});

	it('deletes nothing when any of the saves fails', async () => {
		catalog['acme/PLA/gone'] = { id: 'gone', uuid: S(1) };
		catalog['acme/PLA/gone/red'] = { id: 'red', slug: 'red', uuid: S(3), sizes: [] };
		catalog['acme/PLA/keep'] = { id: 'keep', uuid: S(2) };
		catalog['acme/PLA/keep/red'] = { id: 'red', slug: 'red', uuid: S(5), sizes: [] };
		mocks.saveVariant.mockResolvedValue(false);

		const result = await redirectAndDelete({ ...SOURCE, uuid: S(1) }, TARGET);

		expect(result.success).toBe(false);
		expect(result.message).toContain('red');
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});

	it('pairs a regular spool and a refill of the same size apart (the Spectrum case)', async () => {
		catalog['acme/PLA/basic/old'] = {
			id: 'old',
			uuid: S(1),
			sizes: [
				{
					uuid: S(11),
					filament_weight: 1000,
					diameter: 1.75,
					spool_refill: true,
					container_material: 'refill',
					ean: 'X'
				},
				{ uuid: S(12), filament_weight: 1000, diameter: 1.75, ean: 'Y' }
			]
		};
		catalog['acme/PLA/basic/new'] = {
			id: 'new',
			uuid: S(2),
			sizes: [{ uuid: S(21), filament_weight: 1000, diameter: 1.75 }]
		};

		const result = await redirectAndDelete(variantSource('old', S(1)), variantTarget('new'));

		const [{ next }] = saved(mocks.saveVariant);
		// The regular spool lands on the regular spool; the refill has no partner, so the variant.
		expect(next.sizes[0].moved_from).toEqual([S(12)]);
		expect(next.moved_from).toEqual([S(1), S(11)]);
		expect(result.success).toBe(true);
	});

	it('undoes the saves already made when a later one fails, and deletes nothing', async () => {
		catalog['acme/PLA/gone'] = { id: 'gone', uuid: S(1) };
		catalog['acme/PLA/gone/red'] = { id: 'red', slug: 'red', name: 'Red', uuid: S(3), sizes: [] };
		catalog['acme/PLA/keep'] = { id: 'keep', uuid: S(2), name: 'Keep' };
		catalog['acme/PLA/keep/red'] = { id: 'red', slug: 'red', name: 'Red', uuid: S(5), sizes: [] };
		const order: string[] = [];
		mocks.saveFilament.mockImplementation(async (_b, _m, _f, next) => {
			order.push(`filament ${next.moved_from ? 'redirect' : 'restore'}`);
			return true;
		});
		mocks.saveVariant.mockImplementation(async () => {
			order.push('variant');
			return false;
		});

		const result = await redirectAndDelete({ ...SOURCE, uuid: S(1) }, TARGET);

		expect(order).toEqual(['filament redirect', 'variant', 'filament restore']);
		// The compensating write puts back exactly what was there, over what was saved.
		const [redirect, restore] = saved(mocks.saveFilament);
		expect(restore.next).toEqual(redirect.prev);
		expect(restore.prev).toEqual(redirect.next);
		expect(restore.next.moved_from).toBeUndefined();
		expect(result.success).toBe(false);
		expect(result.message).toBe(
			'Failed to record the redirect on "Red". The redirect was undone and nothing was deleted.'
		);
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});

	it('says so when undoing a save fails too', async () => {
		catalog['acme/PLA/gone'] = { id: 'gone', uuid: S(1) };
		catalog['acme/PLA/gone/red'] = { id: 'red', slug: 'red', name: 'Red', uuid: S(3), sizes: [] };
		catalog['acme/PLA/gone/blue'] = {
			id: 'blue',
			slug: 'blue',
			name: 'Blue',
			uuid: S(4),
			sizes: []
		};
		catalog['acme/PLA/keep'] = { id: 'keep', uuid: S(2), name: 'Keep' };
		catalog['acme/PLA/keep/red'] = { id: 'red', slug: 'red', name: 'Red', uuid: S(5), sizes: [] };
		catalog['acme/PLA/keep/blue'] = {
			id: 'blue',
			slug: 'blue',
			name: 'Blue',
			uuid: S(6),
			sizes: []
		};
		// Keep and Red save; Blue fails. Undoing Red works, undoing Keep throws.
		let filamentSaves = 0;
		mocks.saveFilament.mockImplementation(async () => {
			if (++filamentSaves > 1) throw new Error('quota');
			return true;
		});
		mocks.saveVariant.mockImplementation(async (_b, _m, _f, v) => v !== 'blue');

		const result = await redirectAndDelete({ ...SOURCE, uuid: S(1) }, TARGET);

		expect(mocks.saveVariant.mock.calls.map((call) => call[3])).toEqual(['red', 'blue', 'red']);
		expect(mocks.saveFilament).toHaveBeenCalledTimes(2);
		expect(result.success).toBe(false);
		expect(result.message).toBe(
			'Failed to record the redirect on "Blue", and undoing the rest of the redirect failed on "Keep": it keeps part of it as a pending change. Nothing was deleted.'
		);
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});

	it('saves and deletes nothing when the entries under the source cannot be read', async () => {
		catalog['acme/PLA/keep'] = { id: 'keep', uuid: S(2) };
		mocks.loadVariants.mockRejectedValue(new Error('Failed to load variants'));

		const result = await redirectAndDelete({ ...SOURCE, uuid: S(1) }, TARGET);

		expect(result.success).toBe(false);
		expect(result.message).toMatch(/nothing was deleted/);
		expect(mocks.saveFilament).not.toHaveBeenCalled();
		expect(mocks.deleteEntity).not.toHaveBeenCalled();
	});
});

/** `pair_sizes` in ofd/merge.py pairs the same way; a divergence redirects to the wrong spool. */
describe('pairSpools', () => {
	const spool = (weight: number, extra: Record<string, unknown> = {}) => ({
		filament_weight: weight,
		diameter: 1.75,
		...extra
	});

	it('pairs a regular spool with the regular target, never a refill (the Spectrum case)', () => {
		const target = [spool(1000)];
		const source = [
			spool(1000, { spool_refill: true, container_material: 'refill', ean: 'X' }),
			spool(1000, { ean: 'Y' })
		];
		expect(pairSpools(source, target)).toEqual([-1, 0]);
	});

	it('takes either refill marker', () => {
		expect(pairSpools([spool(1000, { spool_refill: true })], [spool(1000)])).toEqual([-1]);
		expect(
			pairSpools(
				[spool(1000, { container_material: 'refill' })],
				[spool(1000, { spool_refill: true })]
			)
		).toEqual([0]);
	});

	it('needs the same weight and diameter', () => {
		expect(pairSpools([spool(1000)], [spool(750), { ...spool(1000), diameter: 2.85 }])).toEqual([
			-1
		]);
	});

	it('pairs in order when nothing tells the spools apart', () => {
		expect(pairSpools([spool(1000), spool(1000)], [spool(1000), spool(1000)])).toEqual([0, 1]);
	});

	it('lets a shared barcode beat list order', () => {
		const target = [spool(1000, { gtin: 'A' }), spool(1000, { gtin: 'B' })];
		expect(pairSpools([spool(1000, { gtin: 'B' }), spool(1000)], target)).toEqual([1, 0]);
		// gtin and ean are one set of barcodes, trimmed.
		expect(pairSpools([spool(1000, { ean: ' B ' })], target)).toEqual([1]);
	});

	it('never pairs spools whose barcodes conflict', () => {
		expect(pairSpools([spool(1000, { gtin: 'A' })], [spool(1000, { ean: 'B' })])).toEqual([-1]);
		// A spool without a barcode is still a candidate.
		expect(pairSpools([spool(1000, { gtin: 'A' })], [spool(1000)])).toEqual([0]);
		expect(pairSpools([spool(1000, { gtin: ' ' })], [spool(1000, { gtin: 'B' })])).toEqual([0]);
	});

	it('pairs by article number before order, and never across different ones', () => {
		const target = [
			spool(1000, { article_number: 'PLA-1' }),
			spool(1000, { article_number: 'PLA-2' })
		];
		expect(pairSpools([spool(1000, { article_number: ' PLA-2 ' })], target)).toEqual([1]);
		expect(pairSpools([spool(1000, { article_number: 'PLA-3' })], target)).toEqual([-1]);
		// A spool without one takes the first free spool.
		expect(pairSpools([spool(1000, { article_number: 'PLA-2' }), spool(1000)], target)).toEqual([
			1, 0
		]);
	});

	it('ranks a barcode above an article number', () => {
		const target = [spool(1000, { article_number: 'A1' }), spool(1000, { gtin: 'G' })];
		expect(
			pairSpools([spool(1000, { article_number: 'A1', gtin: 'G' }), spool(1000)], target)
		).toEqual([1, 0]);
	});

	it('reuses a target spool only when there is no free one left', () => {
		const target = [spool(1000, { gtin: 'A' }), spool(250)];
		expect(pairSpools([spool(1000), spool(1000, { gtin: 'A' }), spool(250)], target)).toEqual([
			0, 0, 1
		]);
		// The later pass: the first compatible target, paired or not.
		expect(pairSpools([spool(1000), spool(1000)], [spool(500), spool(1000), spool(1000)])).toEqual([
			1, 2
		]);
		expect(pairSpools([spool(1000), spool(1000), spool(1000)], [spool(1000), spool(1000)])).toEqual(
			[0, 1, 0]
		);
	});

	it('pairs nothing onto no spools', () => {
		expect(pairSpools([spool(1000)], [])).toEqual([-1]);
		expect(pairSpools([], [spool(1000)])).toEqual([]);
	});
});

describe('loadVariantTargets', () => {
	beforeEach(() => vi.clearAllMocks());

	it('lists a filament’s variants as targets', async () => {
		mocks.loadVariants.mockResolvedValue([
			{ id: 'red', slug: 'red', name: 'Red' },
			{ id: 'blue', name: 'Blue' }
		]);

		const targets = await loadVariantTargets('brands/acme/materials/PLA/filaments/keep');

		expect(mocks.loadVariants).toHaveBeenCalledWith('acme', 'PLA', 'keep');
		expect(targets).toEqual([
			{
				path: 'brands/acme/materials/PLA/filaments/keep/variants/red',
				name: 'Red',
				href: '/brands/acme/PLA/keep/red'
			},
			{
				path: 'brands/acme/materials/PLA/filaments/keep/variants/blue',
				name: 'Blue',
				href: '/brands/acme/PLA/keep/blue'
			}
		]);
	});

	it('returns nothing for a path that is not a filament', async () => {
		expect(await loadVariantTargets('brands/acme')).toEqual([]);
		expect(mocks.loadVariants).not.toHaveBeenCalled();
	});
});
