import { describe, it, expect } from 'vitest';
import { unmanagedSizeFields, unmanagedLinkFields, restoreSizeFields } from '../sizePassthrough';

describe('unmanagedSizeFields', () => {
	it('keeps the fields the variant form does not edit', () => {
		expect(
			unmanagedSizeFields({
				uuid: 'u-1',
				filament_weight: 1000,
				diameter: 1.75,
				spool_refill: false,
				ean: '6971636403579',
				container_width: 68,
				container_outer_diameter: 200,
				container_hole_diameter: 53,
				barcode_identifier: 'ABC',
				nfc_identifier: 'NFC',
				qr_identifier: 'QR',
				gtin: '123',
				container_material: 'plastic',
				discontinued: false,
				purchase_links: []
			})
		).toEqual({
			spool_refill: false,
			ean: '6971636403579',
			container_width: 68,
			container_outer_diameter: 200,
			container_hole_diameter: 53,
			barcode_identifier: 'ABC',
			nfc_identifier: 'NFC',
			qr_identifier: 'QR'
		});
	});

	it('never carries the cloud dataset ids', () => {
		expect(unmanagedSizeFields({ id: 'x', variant_id: 'y', filament_weight: 1000 })).toEqual({});
	});

	it('copies values rather than sharing them', () => {
		const size = { future_field: { nested: [1, 2] } };
		const extra = unmanagedSizeFields(size);
		(extra.future_field as { nested: number[] }).nested.push(3);
		expect(size.future_field.nested).toEqual([1, 2]);
	});

	it('returns nothing for a non-object', () => {
		expect(unmanagedSizeFields(undefined)).toEqual({});
		expect(unmanagedSizeFields([1])).toEqual({});
	});
});

describe('unmanagedLinkFields', () => {
	it('keeps link fields other than store and URL', () => {
		expect(
			unmanagedLinkFields({
				store_id: 's',
				url: 'https://example.com/p',
				ships_from: ['DE'],
				ships_to: 'EU',
				affiliate: true,
				id: 'cloud-id',
				size_id: 'cloud-size-id'
			})
		).toEqual({ ships_from: ['DE'], ships_to: 'EU', affiliate: true });
	});
});

describe('restoreSizeFields', () => {
	it('restores spool_refill: false on a spool that is still not a refill (#929)', () => {
		expect(restoreSizeFields({ spool_refill: false }, undefined)).toEqual({ spool_refill: false });
		expect(restoreSizeFields({ spool_refill: false }, 'cardboard')).toEqual({
			spool_refill: false
		});
	});

	it('restores spool_refill: true alongside container_material: refill', () => {
		expect(restoreSizeFields({ spool_refill: true }, 'refill')).toEqual({ spool_refill: true });
	});

	it('drops spool_refill once it contradicts the submitted container material', () => {
		expect(restoreSizeFields({ spool_refill: false, ean: '1' }, 'refill')).toEqual({ ean: '1' });
		expect(restoreSizeFields({ spool_refill: true }, 'plastic')).toEqual({});
		expect(restoreSizeFields({ spool_refill: true }, undefined)).toEqual({});
	});

	it('handles a spool with nothing set aside', () => {
		expect(restoreSizeFields(undefined, 'plastic')).toEqual({});
	});
});
