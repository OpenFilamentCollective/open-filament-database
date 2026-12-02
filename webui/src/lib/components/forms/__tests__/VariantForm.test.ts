/**
 * Round trips through VariantForm: an existing variant is loaded, one unrelated field is
 * edited, and what the form submits must still carry everything that wasn't touched.
 *
 * Regression tests for web-editor PR #929, where editing variants (e.g. only marking
 * them not discontinued) collapsed multi-colour `color_hex` arrays to their first colour
 * and deleted `spool_refill: false` from spools nobody had edited.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import VariantForm from '../VariantForm.svelte';
import { environment, apiBaseUrl } from '$lib/stores/environment';
import { apiFetch, clearApiCache } from '$lib/utils/api';

const SCHEMA_DIR = resolve(__dirname, '../../../../../../schemas');
const readSchema = (name: string) =>
	JSON.parse(readFileSync(resolve(SCHEMA_DIR, `${name}_schema.json`), 'utf-8'));
const variantSchema = readSchema('variant');
const sizesSchema = readSchema('sizes');

const CLOUD = 'https://api.example.test';
const RAINBOW_PATH = '/api/brands/creality/materials/PLA/filaments/silk_pla/variants/rainbow';

const RAINBOW_COLOURS = ['#8846AE', '#4E7642', '#2E56F1', '#FCE575', '#AD4F54'];

/**
 * data/creality/PLA/silk_pla/rainbow as api.openfilamentdatabase.org serves it: `color_hex`
 * flattened to the first colour with the full list in `color_hexes`, plus the dataset's
 * synthetic ids. The spool is hyper_luminous_pla/blue's, which carries `spool_refill: false`.
 */
const CLOUD_RAINBOW = {
	uuid: '3f1f5b1d-8878-4ace-a8f7-414910d80e01',
	id: '58e69d7b-3b65-544d-976b-d46f4f081796',
	name: 'Rainbow',
	color_hex: '#8846AE',
	traits: { silk: true, gradual_color_change: true },
	filament_id: 'cfd2ef07-2563-52d4-ae90-8d833d06ec6d',
	slug: 'rainbow',
	discontinued: false,
	color_hexes: RAINBOW_COLOURS,
	sizes: [
		{
			uuid: '3f19a6cc-0885-474c-9367-e721d457fda3',
			filament_weight: 1000,
			diameter: 1.75,
			spool_refill: false,
			empty_spool_weight: 250,
			spool_core_diameter: 100,
			discontinued: false,
			id: '3b84f4f2-22d2-5406-aa1e-2ee413d61b33',
			variant_id: '58e69d7b-3b65-544d-976b-d46f4f081796'
		}
	]
};

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

/**
 * Serve the cloud dataset and the schemas the form fetches; everything else 404s. The
 * variant schema is fetched by the form itself, as in the app (no caller passes `schema`).
 */
function routeFetch(input: RequestInfo | URL): Promise<Response> {
	const url = String(input);
	if (url === `${CLOUD}/api/v1/stores/index.json`) {
		return Promise.resolve(
			jsonResponse({
				stores: [{ id: 'uuid-creality-store', slug: 'crealitystore', name: 'Creality' }]
			})
		);
	}
	if (url === '/api/stores') {
		return Promise.resolve(jsonResponse([{ id: 'crealitystore', name: 'Creality' }]));
	}
	if (url === `${CLOUD}/api/v1${RAINBOW_PATH.replace('/api', '')}.json`) {
		return Promise.resolve(jsonResponse(CLOUD_RAINBOW));
	}
	if (url === '/api/schemas/variant' || url === `${CLOUD}/api/v1/schemas/variant_schema.json`) {
		return Promise.resolve(jsonResponse(variantSchema));
	}
	if (url === '/api/schemas/sizes' || url === `${CLOUD}/api/v1/schemas/sizes_schema.json`) {
		return Promise.resolve(jsonResponse(sizesSchema));
	}
	return Promise.resolve(new Response('not found', { status: 404 }));
}

/** Mark the variant (not a spool) discontinued — the kind of small edit #929 made. */
async function toggleVariantDiscontinued() {
	const checkbox = await waitFor(() => {
		const el = document.getElementById('discontinued');
		if (!el) throw new Error('variant discontinued checkbox not rendered yet');
		return el;
	});
	await fireEvent.click(checkbox);
}

async function submit(onSubmit: ReturnType<typeof vi.fn>) {
	await fireEvent.click(screen.getByRole('button', { name: 'Update Variant' }));
	expect(onSubmit).toHaveBeenCalledTimes(1);
	return onSubmit.mock.calls[0][0];
}

describe('VariantForm round trip', () => {
	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(routeFetch));
		clearApiCache();
	});

	afterEach(() => {
		environment.set('local');
		apiBaseUrl.set('');
		clearApiCache();
		vi.unstubAllGlobals();
	});

	describe('variant loaded from the cloud dataset', () => {
		beforeEach(() => {
			environment.set('cloud');
			apiBaseUrl.set(CLOUD);
		});

		it('keeps every colour of a multi-colour variant when another field is edited', async () => {
			const variant = await (await apiFetch(RAINBOW_PATH)).json();
			const onSubmit = vi.fn();
			render(VariantForm, { variant, onSubmit });

			// All five colours are shown, not just the first.
			await waitFor(() => expect(screen.getByLabelText('Color 5 hex')).toBeTruthy());

			await toggleVariantDiscontinued();
			const submitted = await submit(onSubmit);

			expect(submitted.color_hex).toEqual(RAINBOW_COLOURS);
			expect(submitted.discontinued).toBe(true);
			expect(submitted).not.toHaveProperty('color_hexes');
		});

		it('keeps spool_refill: false on a spool that was not edited', async () => {
			const variant = await (await apiFetch(RAINBOW_PATH)).json();
			const onSubmit = vi.fn();
			render(VariantForm, { variant, onSubmit });

			await toggleVariantDiscontinued();
			const submitted = await submit(onSubmit);

			expect(submitted.sizes).toHaveLength(1);
			expect(submitted.sizes[0]).toEqual({
				uuid: '3f19a6cc-0885-474c-9367-e721d457fda3',
				filament_weight: 1000,
				diameter: 1.75,
				spool_refill: false,
				empty_spool_weight: 250,
				spool_core_diameter: 100,
				discontinued: false
			});
		});
	});

	describe('variant in the on-disk shape (local mode)', () => {
		const LOCAL_VARIANT = {
			id: 'golden_red',
			slug: 'golden_red',
			uuid: '48294219-bb9f-4091-857c-ac10222137ac',
			name: 'Golden-Red',
			color_hex: ['#F6C500', '#E03F26'],
			traits: { silk: true },
			sizes: [
				{
					uuid: '3ff64c59-f483-4c9d-ada0-5b5631add1d9',
					filament_weight: 1000,
					diameter: 1.75,
					spool_refill: false,
					container_material: 'cardboard',
					container_width: 68,
					container_outer_diameter: 200,
					container_hole_diameter: 53,
					ean: '6971636403579',
					barcode_identifier: 'ABC-123',
					discontinued: false,
					purchase_links: [
						{
							store_id: 'crealitystore',
							url: 'https://store.creality.com/products/silk-pla',
							ships_to: ['US'],
							affiliate: false
						}
					]
				}
			]
		};

		it('keeps the colour array and every spool field the form does not show', async () => {
			const onSubmit = vi.fn();
			render(VariantForm, { variant: LOCAL_VARIANT, onSubmit });

			await toggleVariantDiscontinued();
			const submitted = await submit(onSubmit);

			expect(submitted.color_hex).toEqual(['#F6C500', '#E03F26']);
			expect(submitted.sizes[0]).toEqual({
				uuid: '3ff64c59-f483-4c9d-ada0-5b5631add1d9',
				filament_weight: 1000,
				diameter: 1.75,
				spool_refill: false,
				container_material: 'cardboard',
				container_width: 68,
				container_outer_diameter: 200,
				container_hole_diameter: 53,
				ean: '6971636403579',
				barcode_identifier: 'ABC-123',
				discontinued: false,
				purchase_links: [
					{
						store_id: 'crealitystore',
						url: 'https://store.creality.com/products/silk-pla',
						ships_to: ['US'],
						affiliate: false
					}
				]
			});
		});

		it('drops spool_refill: false once the spool is changed to a refill', async () => {
			const onSubmit = vi.fn();
			render(VariantForm, { variant: LOCAL_VARIANT, onSubmit });

			const select = (await waitFor(() => {
				const el = document.getElementById('size-1-container-material');
				if (!el) throw new Error('size card not rendered yet');
				return el;
			})) as HTMLSelectElement;
			select.value = 'refill';
			await fireEvent.change(select);
			const submitted = await submit(onSubmit);

			expect(submitted.sizes[0].container_material).toBe('refill');
			expect(submitted.sizes[0]).not.toHaveProperty('spool_refill');
			// The rest still rides along.
			expect(submitted.sizes[0].container_width).toBe(68);
		});
	});
});
