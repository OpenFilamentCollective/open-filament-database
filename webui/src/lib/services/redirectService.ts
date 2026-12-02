/**
 * Redirect Service
 *
 * Deleting an entry throws away its canonical UUID, and every downstream consumer
 * that resolved that UUID breaks. Redirecting instead records the deleted entry's
 * UUID on its replacement's `moved_from`, so old references keep resolving
 * (see `api/v1/uuid-index.json`, built by ofd/builder/exporters/uuid_index_exporter.py).
 *
 * A delete takes everything under the entry with it: a variant's spools, a filament's
 * variants and their spools, and so on up to a brand. Each of those UUIDs is redirected
 * too, or `ofd uuid continuity` fails on it (#877 lost 97 spool UUIDs this way):
 *  - children pair with the replacement's children by slug (a material by its type);
 *  - spools pair by `pairSpools` ($lib/utils/spoolPairing), which mirrors `pair_sizes` in
 *    ofd/merge.py (keep the two in lockstep): weight, diameter and refill must agree, and a
 *    shared barcode or article number decides between several candidates;
 *  - a paired descendant's UUID goes on its partner's `moved_from`;
 *  - an unpaired one's UUID, and those of everything under it, go on the nearest paired
 *    ancestor in the replacement, ultimately the replacement itself. Old references then
 *    resolve to the closest survivor.
 *
 * The redirects and the deletion are separate staged changes — the change tree has no
 * transaction, and the export pipeline expects both. Everything is read and planned
 * before anything is staged, and the deletion is staged only after every redirect saved.
 * When a save fails partway, the ones before it are undone by saving their previous value
 * back (a compensating write), and nothing is deleted.
 */

import { db } from '$lib/services/database';
import { deleteEntity, type DeleteResult } from '$lib/services/entityService';
import {
	opsForPath,
	entityOps,
	type EntityOps,
	type Redirectable
} from '$lib/services/entityRegistry';
import { buildPath } from '$lib/utils/changePaths';
import { pairSpools } from '$lib/utils/spoolPairing';
import type { EntityPath } from '$lib/types/changeTree';

/** A chosen replacement, resolved to change-tree coordinates. */
export interface RedirectTarget {
	/** Change-tree path, e.g. brands/acme/materials/PLA/filaments/foo */
	path: string;
	name: string;
	/** App route, for post-redirect navigation. */
	href: string;
	/** Display-only context, e.g. "Acme · PLA". */
	context?: string;
}

/** The entity being deleted, described by the page that owns it. */
export interface RedirectSource {
	type: EntityPath['type'];
	/** Change-tree path of the entity being deleted. */
	path: string;
	/** Human-readable type, e.g. "Filament". */
	label: string;
	name: string;
	uuid?: string;
	movedFrom?: string[];
	/** The page's own `db.deleteX(...)` call. */
	deleteFn: () => Promise<boolean>;
}

export interface RedirectDeleteResult extends DeleteResult {
	/**
	 * UUIDs newly written onto the target and the entries under it — empty when there was
	 * nothing to record.
	 */
	recorded?: string[];
	targetHref?: string;
	targetName?: string;
}

/**
 * Union `source`'s uuid (and any `moved_from` it already carried) into
 * `target.moved_from`, returning the new list and the UUIDs it added.
 *
 * Mirrors `_absorb_moved_from` in ofd/uuids.py — keep the two in lockstep:
 *  - normalize with trim + lowercase; ignore non-strings and empties
 *  - candidate order is source uuid first, then its own moved_from (chains flatten)
 *  - never record the target's own uuid (no self-redirect)
 *  - dedupe case-insensitively; entries already on the target keep their casing
 */
export function absorbMovedFrom(
	target: Redirectable,
	source: Pick<Redirectable, 'uuid' | 'moved_from'>
): { movedFrom: string[]; added: string[] } {
	const norm = (value: unknown): string =>
		typeof value === 'string' ? value.trim().toLowerCase() : '';

	const current = Array.isArray(target.moved_from)
		? target.moved_from.filter((x): x is string => typeof x === 'string')
		: [];

	const candidates: string[] = [];
	const sourceUuid = norm(source.uuid);
	if (sourceUuid) candidates.push(sourceUuid);
	if (Array.isArray(source.moved_from)) {
		for (const item of source.moved_from) {
			const n = norm(item);
			if (n) candidates.push(n);
		}
	}
	if (candidates.length === 0) return { movedFrom: current, added: [] };

	const targetUuid = norm(target.uuid);
	const seen = new Set(current.map((x) => x.trim().toLowerCase()));
	const movedFrom = [...current];
	const added: string[] = [];

	for (const candidate of candidates) {
		if (candidate === targetUuid || seen.has(candidate)) continue;
		movedFrom.push(candidate);
		seen.add(candidate);
		added.push(candidate);
	}

	return { movedFrom, added };
}

// --- Descendants ---

/** An entity in the tree under the source or the replacement, with its coordinates. */
interface TreeNode {
	ep: EntityPath;
	entity: Redirectable;
}

type Identity = Pick<Redirectable, 'uuid' | 'moved_from'>;

/** A replacement entity that gets redirects recorded: its working copy, saved once. */
interface PlannedSave {
	ep: EntityPath;
	ops: EntityOps<any>;
	/** As loaded, identity in repo form (see `repoIdentity`). */
	previous: Redirectable;
	/** `previous` with the redirects (its own `moved_from`, its spools') added. */
	next: Redirectable;
	changed: boolean;
}

/** The path segment that names an entity under its parent; children pair on it. */
function segmentOf(ep: EntityPath): string {
	switch (ep.type) {
		case 'store':
			return ep.storeId;
		case 'brand':
			return ep.brandId;
		case 'material':
			return ep.materialType;
		case 'filament':
			return ep.filamentId;
		case 'variant':
			return ep.variantSlug;
	}
}

function keyOf(entity: Redirectable, ...fields: string[]): string {
	for (const field of fields) {
		const value = entity[field];
		if (typeof value === 'string' && value) return value;
	}
	return '';
}

const asList = (items: unknown): Redirectable[] =>
	Array.isArray(items) ? items.filter((i) => i && typeof i === 'object') : [];

/**
 * The child entities of `ep`, each read in full: a list endpoint may serve summaries
 * without `uuid`, `moved_from` or a variant's `sizes`. A variant's spools are not
 * entities of their own; they are in its `sizes` (`spoolsOf`).
 */
async function childrenOf(ep: EntityPath): Promise<TreeNode[]> {
	let eps: EntityPath[] = [];
	if (ep.type === 'brand') {
		eps = asList(await db.loadMaterials(ep.brandId)).map((m) => ({
			type: 'material',
			brandId: ep.brandId,
			materialType: keyOf(m, 'materialType', 'slug', 'material', 'id')
		}));
	} else if (ep.type === 'material') {
		eps = asList(await db.loadFilaments(ep.brandId, ep.materialType)).map((f) => ({
			type: 'filament',
			brandId: ep.brandId,
			materialType: ep.materialType,
			filamentId: keyOf(f, 'slug', 'id')
		}));
	} else if (ep.type === 'filament') {
		eps = asList(await db.loadVariants(ep.brandId, ep.materialType, ep.filamentId)).map((v) => ({
			type: 'variant',
			brandId: ep.brandId,
			materialType: ep.materialType,
			filamentId: ep.filamentId,
			variantSlug: keyOf(v, 'slug', 'id')
		}));
	}
	const nodes = await Promise.all(
		eps
			.filter((child) => segmentOf(child))
			.map(async (child) => ({
				ep: child,
				entity: await (entityOps[child.type] as EntityOps<any>).get(child)
			}))
	);
	return nodes.filter((node): node is TreeNode => !!node.entity);
}

function spoolsOf(entity: Redirectable): Redirectable[] {
	return asList(entity.sizes);
}

// --- Spool pairing (`pair_sizes` in ofd/merge.py; keep the two in lockstep) ---

export { pairSpools };

/** Every identity in a subtree: the entity's own, its spools', then its descendants'. */
async function subtreeIdentities(node: TreeNode): Promise<Identity[]> {
	const found: Identity[] = [node.entity, ...spoolsOf(node.entity)];
	for (const child of await childrenOf(node.ep)) found.push(...(await subtreeIdentities(child)));
	return found;
}

/**
 * Plan the redirects of a source subtree onto a replacement subtree: which replacement
 * entities get which UUIDs. Reads everything it needs; saves nothing.
 */
async function planRedirect(
	source: TreeNode,
	sourceIdentity: Identity,
	target: TreeNode
): Promise<{ saves: PlannedSave[]; recorded: string[] }> {
	const saves = new Map<string, PlannedSave>();
	const recorded: string[] = [];

	/** The working copy of a replacement entity, made on first use. */
	const working = (node: TreeNode): PlannedSave => {
		const key = buildPath(node.ep).toLowerCase();
		let save = saves.get(key);
		if (!save) {
			const ops = entityOps[node.ep.type] as EntityOps<any>;
			// Normalize identity on both sides: a cloud payload's `id` is a UUID, which
			// fails the repo's slug pattern and folder-name check. Normalizing the
			// original too keeps the staged change down to the `moved_from` additions.
			const previous = { ...node.entity, ...ops.repoIdentity(node.ep, node.entity) };
			const next = { ...previous };
			if (Array.isArray(previous.sizes)) next.sizes = previous.sizes.map((s: any) => ({ ...s }));
			save = { ep: node.ep, ops, previous, next, changed: false };
			saves.set(key, save);
		}
		return save;
	};

	/** Record `identity` on `into` (the save's entity, or one of its spools). */
	const record = (save: PlannedSave, into: Redirectable, identity: Identity) => {
		const { movedFrom, added } = absorbMovedFrom(into, identity);
		if (added.length === 0) return;
		into.moved_from = movedFrom;
		recorded.push(...added);
		save.changed = true;
	};

	const pair = async (from: TreeNode, to: TreeNode): Promise<void> => {
		const save = working(to);
		// Spools: each on its partner (`pairSpools`), an unpaired one on the variant itself.
		const targetSpools = spoolsOf(save.next);
		const sourceSpools = spoolsOf(from.entity);
		const partnerOf = pairSpools(sourceSpools, targetSpools);
		sourceSpools.forEach((spool, i) => {
			record(save, partnerOf[i] === -1 ? save.next : targetSpools[partnerOf[i]], spool);
		});

		const partners = new Map<string, TreeNode>();
		for (const child of await childrenOf(to.ep)) {
			const key = segmentOf(child.ep).toLowerCase();
			if (!partners.has(key)) partners.set(key, child);
		}
		for (const child of await childrenOf(from.ep)) {
			const partner = partners.get(segmentOf(child.ep).toLowerCase());
			if (partner) {
				record(working(partner), working(partner).next, child.entity);
				await pair(child, partner);
			} else {
				for (const identity of await subtreeIdentities(child)) record(save, save.next, identity);
			}
		}
	};

	const top = working(target);
	record(top, top.next, sourceIdentity);
	await pair(source, target);

	return { saves: [...saves.values()].filter((save) => save.changed), recorded };
}

/** Stage `next` over `prev`; a save that throws counts as failed. */
async function trySave(
	ops: EntityOps<any>,
	ep: EntityPath,
	next: Redirectable,
	prev: Redirectable
): Promise<boolean> {
	try {
		return await ops.save(ep, next, prev);
	} catch {
		return false;
	}
}

/**
 * Record a redirect from `source` (and everything under it) onto `target`, then delete
 * the source. Pass `target: null` for a plain delete with no redirect recorded.
 *
 * All or nothing as far as the change tree allows: if a redirect can't be saved, the ones
 * already saved are put back to their previous value and the source is not deleted.
 */
export async function redirectAndDelete(
	source: RedirectSource,
	target: RedirectTarget | null
): Promise<RedirectDeleteResult> {
	if (!target) {
		return deleteEntity(source.path, source.label, source.deleteFn);
	}

	const resolved = opsForPath(target.path);
	if (!resolved) {
		return { success: false, message: 'Could not resolve the replacement entry.' };
	}
	const { ep, ops } = resolved;

	const typeName = source.label.toLowerCase();
	if (ep.type !== source.type) {
		return { success: false, message: `A ${typeName} can only redirect to another ${typeName}.` };
	}

	// No self-redirect — and defensively, no target nested under the source, which
	// the source's own cascade would delete right after recording the redirect.
	const sourcePath = source.path.toLowerCase();
	const targetPath = target.path.toLowerCase();
	if (targetPath === sourcePath || targetPath.startsWith(`${sourcePath}/`)) {
		return { success: false, message: `A ${typeName} cannot redirect to itself.` };
	}

	const targetEntity = await ops.get(ep);
	if (!targetEntity) {
		return { success: false, message: `Replacement ${typeName} not found.` };
	}

	const sourceEp = opsForPath(source.path)?.ep;
	if (!sourceEp) {
		return { success: false, message: `Could not resolve the ${typeName} being deleted.` };
	}

	// Read the whole source subtree (and the replacement's) before staging anything: a
	// descendant that can't be read would lose its UUID, so the delete stops instead.
	let plan: Awaited<ReturnType<typeof planRedirect>>;
	try {
		// Only a variant's own data is needed: its spools. The rest is listed by path.
		const sourceEntity: Redirectable | null =
			sourceEp.type === 'variant' ? await ops.get(sourceEp) : {};
		if (!sourceEntity) throw new Error(`"${source.name}" could not be read`);
		plan = await planRedirect(
			{ ep: sourceEp, entity: sourceEntity },
			{ uuid: source.uuid, moved_from: source.movedFrom },
			{ ep, entity: targetEntity }
		);
	} catch (err) {
		const detail = err instanceof Error ? `: ${err.message}` : '';
		return {
			success: false,
			message: `Could not read what this ${typeName} contains, so nothing was deleted${detail}.`
		};
	}

	// Stage the redirects on the replacement *before* the deletion: once the source's
	// delete is staged, a target that sits under it would no longer resolve. Only entities
	// that actually got something are saved, so no no-op update is staged.
	const nameOf = (save: PlannedSave) =>
		buildPath(save.ep) === buildPath(ep) ? target.name : save.ops.nameOf(save.next);
	const done: PlannedSave[] = [];
	for (const save of plan.saves) {
		if (await trySave(save.ops, save.ep, save.next, save.previous)) {
			done.push(save);
			continue;
		}
		const failed = `Failed to record the redirect on "${nameOf(save)}"`;
		if (done.length === 0) return { success: false, message: `${failed}, so nothing was deleted.` };
		// Half a redirect is worse than none: undo the saves before this one, newest first.
		const stuck: string[] = [];
		for (const earlier of done.reverse()) {
			if (!(await trySave(earlier.ops, earlier.ep, earlier.previous, earlier.next)))
				stuck.push(`"${nameOf(earlier)}"`);
		}
		return {
			success: false,
			message:
				stuck.length === 0
					? `${failed}. The redirect was undone and nothing was deleted.`
					: `${failed}, and undoing the rest of the redirect failed on ${stuck.join(', ')}: ${stuck.length === 1 ? 'it keeps' : 'they keep'} part of it as a pending change. Nothing was deleted.`
		};
	}

	const result = await deleteEntity(source.path, source.label, source.deleteFn);
	return { ...result, recorded: plan.recorded, targetHref: target.href, targetName: target.name };
}

/**
 * List a filament's variants as redirect targets.
 *
 * Variants are absent from the search index, so the variant picker is two-step:
 * find the replacement's filament in the index, then pick one of its variants here.
 */
export async function loadVariantTargets(filamentPath: string): Promise<RedirectTarget[]> {
	const resolved = opsForPath(filamentPath);
	if (!resolved || resolved.ep.type !== 'filament') return [];

	const { brandId, materialType, filamentId } = resolved.ep;
	const variants = await db.loadVariants(brandId, materialType, filamentId);

	return variants.map((variant) => {
		const ep: EntityPath = {
			type: 'variant',
			brandId,
			materialType,
			filamentId,
			variantSlug: variant.slug ?? variant.id
		};
		return {
			path: buildPath(ep),
			name: variant.name,
			href: entityOps.variant.hrefOf(ep)
		};
	});
}
