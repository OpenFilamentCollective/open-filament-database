import { get } from 'svelte/store';
import { isLocalMode, apiBaseUrl, isCloudMode } from '$lib/stores/environment';
import { apiCache, getTTLForPath, isCacheEnabled } from './cache';
import { foldCloudColorHexes } from './colorHex';

/**
 * Build the appropriate API URL based on environment mode
 * In local mode: uses relative paths (/api/...)
 * In cloud mode: uses external API with /api/... structure
 *
 * @param path - The API path (e.g., '/api/stores', '/api/brands/acme')
 * @returns The full URL to use for the API call
 */
export function buildApiUrl(path: string): string {
	const baseUrl = get(apiBaseUrl);

	// The flat index endpoints are always served by our own routes (relative). In
	// cloud mode those routes fetch the dedicated CDN file and normalize it — the
	// search index falls back to building a lean one from json/all.json, and the
	// barcode index falls back to an empty table — so the browser always gets the
	// small envelope from the same origin. Without these, the mapping below would
	// send them to `${baseUrl}/api/<name>` and 404.
	if (path === '/api/search-index' || path === '/api/gtin-index') {
		return path;
	}

	if (get(isLocalMode)) {
		// Local mode uses relative paths to local API endpoints
		return path;
	}

	// Cloud mode uses external API with /api/ prefix
	// Map local API paths to cloud API paths

	// Handle stores endpoints
	if (path.startsWith('/api/stores')) {
		// /api/stores -> /api/stores/index.json
		// /api/stores/[id] -> /api/stores/[id].json
		const match = path.match(/^\/api\/stores\/([^/]+)$/);
		if (match) {
			const storeId = match[1];
			return `${baseUrl}/api/v1/stores/${storeId}.json`;
		}
		if (path === '/api/stores') {
			return `${baseUrl}/api/v1/stores/index.json`;
		}
		// Handle logo endpoints (not available in cloud API - return as-is for local handling)
		if (path.includes('/logo')) {
			return path;
		}
	}

	// Handle brands endpoints
	if (path.startsWith('/api/brands')) {
		// /api/brands -> /api/brands/index.json
		// /api/brands/[id] -> /api/brands/[id]/index.json
		// /api/brands/[id]/materials -> /api/brands/[id]/index.json (materials are in the same response)
		// /api/brands/[id]/materials/[type] -> /api/brands/[id]/materials/[type]/index.json
		// /api/brands/[id]/materials/[type]/filaments -> /api/brands/[id]/materials/[type]/index.json
		// /api/brands/[id]/materials/[type]/filaments/[filament] -> /api/brands/[id]/materials/[type]/filaments/[filament]/index.json
		// /api/brands/[id]/materials/[type]/filaments/[filament]/variants/[variant] -> /api/brands/[id]/materials/[type]/filaments/[filament]/variants/[variant].json

		// Handle logo endpoints (not available in cloud API - return as-is for local handling)
		if (path.includes('/logo')) {
			return path;
		}

		// Parse the path to build the cloud API URL
		const match = path.match(/^\/api\/brands\/([^/]+)(?:\/(.+))?$/);
		if (match) {
			const brandId = match[1];
			const subPath = match[2];

			if (!subPath) {
				// /api/brands/[id]
				return `${baseUrl}/api/v1/brands/${brandId}/index.json`;
			}

			if (subPath === 'materials') {
				// In cloud API, materials are included in the brand response
				// /api/brands/[id]/materials -> /api/brands/[id]/index.json
				return `${baseUrl}/api/v1/brands/${brandId}/index.json`;
			}

			// Handle materials, filaments, and variants paths
			const materialMatch = subPath.match(
				/^materials\/([^/]+)(?:\/filaments(?:\/([^/]+)(?:\/variants(?:\/([^/]+))?)?)?)?$/
			);
			if (materialMatch) {
				// Material directories in the dataset are uppercase (e.g. PLA, ABS).
				// Normalize here so a lowercase route param still resolves — this must
				// stay in sync with the server-side mapper in cloudProxy.ts.
				const materialType = materialMatch[1].toUpperCase();
				const filamentName = materialMatch[2];
				const variantId = materialMatch[3];

				// Check if the path ends with /variants (list of variants)
				const isVariantsList = subPath.includes('/variants') && !variantId;

				if (variantId) {
					// /api/brands/[id]/materials/[type]/filaments/[filament]/variants/[variant]
					return `${baseUrl}/api/v1/brands/${brandId}/materials/${materialType}/filaments/${filamentName}/variants/${variantId}.json`;
				} else if (isVariantsList && filamentName) {
					// /api/brands/[id]/materials/[type]/filaments/[filament]/variants
					// Maps to filament endpoint which includes variants
					return `${baseUrl}/api/v1/brands/${brandId}/materials/${materialType}/filaments/${filamentName}/index.json`;
				} else if (filamentName) {
					// /api/brands/[id]/materials/[type]/filaments/[filament]
					return `${baseUrl}/api/v1/brands/${brandId}/materials/${materialType}/filaments/${filamentName}/index.json`;
				} else {
					// /api/brands/[id]/materials/[type] or /api/brands/[id]/materials/[type]/filaments
					// Both map to the material endpoint which includes filaments
					return `${baseUrl}/api/v1/brands/${brandId}/materials/${materialType}/index.json`;
				}
			}
		}

		if (path === '/api/brands') {
			return `${baseUrl}/api/v1/brands/index.json`;
		}
	}

	// Handle schemas endpoints
	if (path.startsWith('/api/schemas')) {
		// /api/schemas/[type] -> /api/schemas/[type]_schema.json
		const match = path.match(/^\/api\/schemas\/([^/]+)$/);
		if (match) {
			const schemaType = match[1];
			return `${baseUrl}/api/v1/schemas/${schemaType}_schema.json`;
		}
		// /api/schemas -> /api/schemas/index.json
		return `${baseUrl}/api/v1/schemas/index.json`;
	}

	// Default: append path to base URL (for any custom endpoints)
	return `${baseUrl}${path}`;
}

/**
 * Cache of store UUID → slug. `apiFetch` fetches the cloud API directly in
 * cloud mode, so the server-side proxy doesn't run for browser loads — we
 * have to rewrite purchase_links.store_id here too.
 */
let storeIdToSlugCache: Map<string, string> | null = null;
let storeIdCachePromise: Promise<Map<string, string>> | null = null;

async function getStoreIdToSlugMap(): Promise<Map<string, string>> {
	if (storeIdToSlugCache) return storeIdToSlugCache;
	if (storeIdCachePromise) return storeIdCachePromise;

	const baseUrl = get(apiBaseUrl);
	storeIdCachePromise = (async () => {
		try {
			const response = await fetch(`${baseUrl}/api/v1/stores/index.json`);
			if (!response.ok) return new Map<string, string>();
			const data = await response.json();
			const map = new Map<string, string>();
			if (data && Array.isArray(data.stores)) {
				for (const store of data.stores) {
					if (store?.id && store?.slug) {
						map.set(store.id, store.slug);
					}
				}
			}
			storeIdToSlugCache = map;
			return map;
		} catch (error) {
			console.error('Failed to build store id→slug map:', error);
			return new Map<string, string>();
		} finally {
			storeIdCachePromise = null;
		}
	})();

	return storeIdCachePromise;
}

/**
 * Strip cloud-only UUID fields from a variant's sizes and purchase links, and
 * rewrite purchase_links.store_id from UUID to slug. The cloud dataset assigns
 * synthetic UUIDs to each size and purchase link that aren't part of the local
 * JSON schema; leaving them in leaks UUIDs into saved change data and breaks
 * submission validation. Also folds the dataset's `color_hexes` back into
 * `color_hex`, so multi-colour variants keep every colour.
 */
function normalizeCloudVariant(variant: any, storeMap: Map<string, string>): any {
	if (!variant || typeof variant !== 'object') return variant;

	const result = foldCloudColorHexes({ ...variant });
	if (result.slug) result.id = result.slug;

	if (Array.isArray(result.sizes)) {
		result.sizes = result.sizes.map((size: any) => {
			if (!size || typeof size !== 'object') return size;
			const { id: _id, variant_id: _vid, ...rest } = size;
			// Migrate legacy `spool_refill` (size- and link-level, both
			// deprecated) to size-level `container_material: 'refill'`; the form always
			// emits the size-level field, so without migration a no-op save
			// generates a spurious sizes diff (link's field disappears, size's
			// gets added). OR across links — if any link was a refill, treat
			// the size as a refill.
			// The size-level `spool_refill` itself is source data (the dataset passes
			// sizes.json through), so it is kept for the form to carry over untouched.
			// The link-level copy is dropped: the builder writes one onto every link.
			let migratedRefill = rest.spool_refill === true;
			if (Array.isArray(rest.purchase_links)) {
				rest.purchase_links = rest.purchase_links.map((link: any) => {
					if (!link || typeof link !== 'object') return link;
					const { id: _lid, size_id: _sid, spool_refill: legacyRefill, ...linkRest } = link;
					if (legacyRefill === true) migratedRefill = true;
					if (linkRest.store_id && storeMap.has(linkRest.store_id)) {
						linkRest.store_id = storeMap.get(linkRest.store_id);
					}
					return linkRest;
				});
			}
			// Default size-level booleans the form always emits, so the baseline
			// matches the form output for unchanged sizes.
			if (migratedRefill && rest.container_material === undefined) rest.container_material = 'refill';
			if (rest.discontinued === undefined) rest.discontinued = false;
			return rest;
		});
	}

	return result;
}

/**
 * Transform cloud API response to match local API structure
 * Cloud API returns: { version, generated_at, count, stores/brands: [...] }
 * Local API returns: [...]
 *
 * @param data - The response data from the API
 * @param path - The original request path
 * @returns Normalized data matching local API structure
 */
async function transformCloudResponse(data: any, path: string): Promise<any> {
	const isCloud = get(isLocalMode) === false;

	if (!isCloud) {
		// Local mode - return as-is
		return data;
	}

	// Cloud mode transformations
	// 1. Transform stores index response
	if (path === '/api/stores') {
		if (data && typeof data === 'object' && 'stores' in data) {
			// Map logo_slug to logo for consistency with local API
			return data.stores.map((store: any) => ({
				...store,
				logo: store.logo_slug || store.logo
			}));
		}
	}

	// 2. Transform brands index response
	if (path === '/api/brands') {
		if (data && typeof data === 'object' && 'brands' in data) {
			// Map logo_slug to logo for consistency with local API
			return data.brands.map((brand: any) => ({
				...brand,
				logo: brand.logo_slug || brand.logo
			}));
		}
	}

	// 3. Transform brand materials endpoint
	// Local: /api/brands/[id]/materials returns array of materials
	// Cloud: /api/brands/[id]/index.json returns brand object with materials array inside
	const materialsMatch = path.match(/^\/api\/brands\/([^/]+)\/materials$/);
	if (materialsMatch && data && typeof data === 'object' && 'materials' in data) {
		// Extract materials array from brand object
		return data.materials;
	}

	// 4. Transform material filaments endpoint
	// Local: /api/brands/[id]/materials/[type]/filaments returns array of filaments
	// Cloud: /api/brands/[id]/materials/[type]/index.json returns material object with filaments array inside
	const filamentsMatch = path.match(/^\/api\/brands\/([^/]+)\/materials\/([^/]+)\/filaments$/);
	if (filamentsMatch && data && typeof data === 'object' && 'filaments' in data) {
		// Extract filaments array from material object
		return data.filaments;
	}

	// 5. Transform filament variants endpoint
	// Local: /api/brands/[id]/materials/[type]/filaments/[filament]/variants returns array of variants
	// Cloud: /api/brands/[id]/materials/[type]/filaments/[filament]/index.json returns filament object with variants array inside
	const variantsMatch = path.match(
		/^\/api\/brands\/([^/]+)\/materials\/([^/]+)\/filaments\/([^/]+)\/variants$/
	);
	if (variantsMatch && data && typeof data === 'object' && 'variants' in data) {
		// Extract variants array from filament object. The list feeds copy/duplicate,
		// so multi-colour variants need their full `color_hex` here too.
		return Array.isArray(data.variants) ? data.variants.map(foldCloudColorHexes) : data.variants;
	}

	// 6. Variant detail: strip cloud-only UUID fields and map store_id UUIDs to
	// slugs so the variant's sizes/purchase_links match the local on-disk shape.
	const variantDetailMatch = path.match(
		/^\/api\/brands\/([^/]+)\/materials\/([^/]+)\/filaments\/([^/]+)\/variants\/([^/]+)$/
	);
	if (variantDetailMatch && data && typeof data === 'object' && Array.isArray(data.sizes)) {
		const storeMap = await getStoreIdToSlugMap();
		return normalizeCloudVariant(data, storeMap);
	}

	// 7. Transform individual store/brand responses to map logo_slug to logo
	// This handles /api/brands/[id] and /api/stores/[id] endpoints
	if (data && typeof data === 'object' && 'logo_slug' in data) {
		return {
			...data,
			logo: data.logo_slug || data.logo
		};
	}

	// For other endpoints, return as-is
	// The cloud API structure matches local API for these
	return data;
}

/**
 * Build an informative Error from a failed API Response.
 *
 * `statusText` is frequently empty over HTTP/2, which is why errors surfaced to
 * users as a bare "Failed to load:" with no cause. This always includes the
 * numeric status (reliable) and, when present, the error message the server put
 * in the response body — so the user sees a real reason. Consumes the body.
 */
export async function apiError(response: Response, prefix = 'Request failed'): Promise<Error> {
	let detail = '';
	try {
		const text = await response.text();
		if (text) {
			try {
				const body = JSON.parse(text);
				detail = body.error || body.message || text;
			} catch {
				detail = text;
			}
		}
	} catch {
		// Body already consumed or unreadable — fall back to status only.
	}

	const status = response.statusText ? `${response.status} ${response.statusText}` : `${response.status}`;
	// Trim overly long bodies (e.g. an HTML error page) to keep the message readable.
	if (detail.length > 200) detail = detail.slice(0, 200) + '…';
	return new Error(`${prefix}: ${status}${detail ? ` — ${detail}` : ''}`);
}

/**
 * Fetch data from an API endpoint with automatic URL building, caching, and response transformation
 * Wraps the standard fetch API with environment-aware URL building, TTL-based caching, and data normalization
 *
 * @param path - The API path (e.g., '/api/stores')
 * @param options - Standard fetch options
 * @returns Promise with the fetch Response
 */
export async function apiFetch(path: string, options?: RequestInit): Promise<Response> {
	const method = options?.method?.toUpperCase() || 'GET';

	// Only cache GET requests in cloud mode when caching is enabled
	const shouldCache = method === 'GET' && get(isCloudMode) && isCacheEnabled();

	// Check cache first for GET requests
	if (shouldCache) {
		const cached = apiCache.get<{ data: any; status: number; statusText: string }>(path);
		if (cached) {
			return new Response(JSON.stringify(cached.data), {
				status: cached.status,
				statusText: cached.statusText,
				headers: { 'Content-Type': 'application/json', 'X-Cache': 'HIT' }
			});
		}
	}

	const url = buildApiUrl(path);
	const response = await fetch(url, options);

	// Only transform and cache GET requests
	if (method !== 'GET' || !response.ok) {
		// Invalidate related cache entries on mutations
		if (method !== 'GET' && response.ok) {
			invalidateCacheForPath(path);
		}
		return response;
	}

	// Clone the response to read it without consuming the original
	const clonedResponse = response.clone();

	try {
		const data = await response.json();
		const transformedData = await transformCloudResponse(data, path);

		// Cache the transformed response in cloud mode
		if (shouldCache) {
			const ttl = getTTLForPath(path);
			apiCache.set(path, {
				data: transformedData,
				status: clonedResponse.status,
				statusText: clonedResponse.statusText
			}, { ttl });
		}

		// Create a new response with transformed data
		return new Response(JSON.stringify(transformedData), {
			status: clonedResponse.status,
			statusText: clonedResponse.statusText,
			headers: new Headers({
				'Content-Type': 'application/json',
				'X-Cache': 'MISS'
			})
		});
	} catch (error) {
		// If JSON parsing fails, return the original response
		return clonedResponse;
	}
}

/**
 * Invalidate cache entries related to a mutated path
 * Called after PUT, POST, DELETE operations
 */
function invalidateCacheForPath(path: string): void {
	// Invalidate the exact path, all children, and all parent paths up the hierarchy
	// e.g., mutating /api/brands/acme/materials/PLA/filaments/foo invalidates:
	//   - /api/brands (index)
	//   - /api/brands/acme (parent brand, may include child counts)
	//   - /api/brands/acme/materials/PLA (parent material)
	//   - /api/brands/acme/materials/PLA/filaments/foo* (the entity and children)

	if (path.startsWith('/api/stores')) {
		apiCache.delete('/api/stores');
		apiCache.deleteByPrefix('/api/stores/');
	} else if (path.startsWith('/api/brands')) {
		apiCache.delete('/api/brands');
		// Walk up the path hierarchy and invalidate each ancestor
		const segments = path.replace(/^\/api\/brands\//, '').split('/');
		let current = '/api/brands';
		for (const segment of segments) {
			current += `/${segment}`;
			apiCache.delete(current);
			apiCache.deleteByPrefix(`${current}/`);
		}
	}
}

/**
 * Clear the API response cache
 * Useful when changes are synced or user wants fresh data
 */
export function clearApiCache(): void {
	apiCache.clear();
}
