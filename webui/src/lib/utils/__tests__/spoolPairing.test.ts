import { describe, it, expect } from 'vitest';
import { pairSpools, spoolsCompatible } from '../spoolPairing';

const kg = (extra: Record<string, unknown> = {}) => ({
	filament_weight: 1000,
	diameter: 1.75,
	...extra
});

describe('spoolsCompatible', () => {
	it('needs the same weight and diameter', () => {
		expect(spoolsCompatible(kg(), kg())).toBe(true);
		expect(spoolsCompatible(kg(), kg({ filament_weight: 750 }))).toBe(false);
		expect(spoolsCompatible(kg(), kg({ diameter: 2.85 }))).toBe(false);
	});

	it('never pairs a refill with a regular spool', () => {
		expect(spoolsCompatible(kg(), kg({ spool_refill: true }))).toBe(false);
		expect(spoolsCompatible(kg(), kg({ container_material: 'refill' }))).toBe(false);
		expect(spoolsCompatible(kg({ spool_refill: true }), kg({ container_material: 'refill' }))).toBe(
			true
		);
	});

	it('treats gtin and ean as one barcode space, and conflicting barcodes as different spools', () => {
		expect(spoolsCompatible(kg({ gtin: '111' }), kg({ ean: '111' }))).toBe(true);
		expect(spoolsCompatible(kg({ gtin: '111' }), kg({ gtin: '222' }))).toBe(false);
		expect(spoolsCompatible(kg({ gtin: '111' }), kg())).toBe(true);
	});

	it('compares barcodes without leading zeros', () => {
		expect(spoolsCompatible(kg({ gtin: '012345678905' }), kg({ ean: '0012345678905' }))).toBe(true);
	});

	it('treats different article numbers as different spools, blank ones as absent', () => {
		expect(spoolsCompatible(kg({ article_number: 'A' }), kg({ article_number: 'B' }))).toBe(false);
		expect(spoolsCompatible(kg({ article_number: ' ' }), kg({ article_number: 'B' }))).toBe(true);
	});
});

describe('pairSpools', () => {
	it('keeps a refill and a regular 1 kg spool apart (the Spectrum case)', () => {
		const source = [
			kg({ spool_refill: true, container_material: 'refill', ean: '5905991403760' }),
			kg({ ean: '5903175652225' })
		];
		expect(pairSpools(source, [kg()])).toEqual([-1, 0]);
	});

	it('prefers a barcode match over list order', () => {
		expect(pairSpools([kg({ gtin: '222' })], [kg(), kg({ gtin: '222' })])).toEqual([1]);
	});

	it('pairs by article number before falling back to order', () => {
		expect(
			pairSpools(
				[kg({ article_number: 'B' })],
				[kg({ article_number: 'A' }), kg({ article_number: 'B' })]
			)
		).toEqual([1]);
	});

	it('does not count two missing article numbers as a match', () => {
		expect(pairSpools([kg(), kg()], [kg({ article_number: 'X' }), kg()])).toEqual([0, 1]);
	});

	it('lets a second spool share a target only in the last pass', () => {
		expect(pairSpools([kg(), kg()], [kg()])).toEqual([0, 0]);
		expect(pairSpools([kg(), kg()], [kg()], { reuse: false })).toEqual([0, -1]);
	});
});
