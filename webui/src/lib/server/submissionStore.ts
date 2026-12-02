/**
 * Tracks submission UUIDs and their associated PR numbers.
 * Primary lookup is stateless (UUID embedded in PR body as HTML comment).
 * This store is a backup index for fast lookup without GitHub API calls.
 *
 * Uses Postgres for persistence (via DATABASE_URL) with in-memory cache.
 * Falls back to in-memory only if DATABASE_URL is not set.
 *
 * Retention: the submitter's email and the stored changes are only needed while the PR is
 * open (notifications, adding to or revising the submission). They're cleared RETENTION_DAYS
 * after the PR is merged or closed (any of CLOSED_STATES), as the contribution terms and the editor promise. The row itself
 * (UUID, PR number, status) has no personal data and stays, so status lookups keep working.
 * Scheduling lives in submissionRetention.ts.
 */
import { getPool, ensureTablesOnce } from './db';

/**
 * `returned` / `rejected`: closed by a maintainer with feedback to fix, or rejected outright
 * (see closeOutcome.ts). `open` again after an amend or a reopen.
 */
export type SubmissionRecordStatus = 'open' | 'merged' | 'closed' | 'changes_requested' | 'returned' | 'rejected';

export interface SubmissionRecord {
	uuid: string;
	prNumber: number;
	prUrl: string;
	createdAt: string; // ISO 8601
	status: SubmissionRecordStatus;
	changeData?: string; // Serialized ChangeExport JSON for deflation
	email?: string; // Submitter email for notifications
	closedAt?: string; // ISO 8601, when the PR was merged or closed
}

/** How long the email and stored changes are kept after the PR is merged or closed. */
export const RETENTION_DAYS = 183; // 6 months
const DAY_MS = 24 * 60 * 60 * 1000;

// In-memory cache
const submissions = new Map<string, SubmissionRecord>();
const prNumberIndex = new Map<number, string>(); // prNumber → uuid

export function trackSubmission(uuid: string, prNumber: number, prUrl: string, changeData?: string, email?: string): void {
	const record: SubmissionRecord = {
		uuid,
		prNumber,
		prUrl,
		createdAt: new Date().toISOString(),
		status: 'open',
		changeData,
		// Re-tracking an existing submission (an amend) without an email must not forget it.
		email: email || submissions.get(uuid)?.email
	};
	submissions.set(uuid, record);
	prNumberIndex.set(prNumber, uuid);
	persistSubmission(record).catch((err) => console.warn('Failed to persist submission:', err));
}

export function getSubmission(uuid: string): SubmissionRecord | undefined {
	return submissions.get(uuid);
}

export function getUuidByPrNumber(prNumber: number): string | undefined {
	return prNumberIndex.get(prNumber);
}

export function getEmailByUuid(uuid: string): string | undefined {
	return submissions.get(uuid)?.email;
}

/** DB fallback for email lookup — used by webhook handler when in-memory cache may be stale */
export async function getEmailByUuidFromDb(uuid: string): Promise<string | undefined> {
	// Try memory first
	const cached = submissions.get(uuid)?.email;
	if (cached) return cached;

	// Fall back to DB
	const pool = getPool();
	if (!pool) return undefined;
	await ensureTablesOnce();
	const result = await pool.query('SELECT email FROM submissions WHERE uuid = $1', [uuid]);
	return result.rows[0]?.email || undefined;
}

/** States in which the PR is closed, merged or not: they start the retention clock. */
const CLOSED_STATES: ReadonlySet<SubmissionRecordStatus> = new Set([
	'merged',
	'closed',
	'returned',
	'rejected'
]);

/**
 * Record a PR's new state. `closedAt` is when GitHub says it was merged or closed, if known;
 * otherwise now. The first close time is kept; going back to `open` (an amend, a revision or
 * a reopen) or a review asking for changes on an open PR clears it.
 */
export function updateStatus(
	uuid: string,
	status: SubmissionRecordStatus,
	closedAt?: string | null
): void {
	const closed = CLOSED_STATES.has(status);
	const record = submissions.get(uuid);
	if (record) {
		record.status = status;
		record.closedAt = closed ? (record.closedAt ?? (closedAt || new Date().toISOString())) : undefined;
	}
	// Persist even when this process hasn't cached the record: the row may still exist.
	const persistedClosedAt = closed ? (record?.closedAt ?? (closedAt || new Date().toISOString())) : null;
	persistStatus(uuid, status, persistedClosedAt).catch((err) =>
		console.warn('Failed to persist status:', err)
	);
}

/** What ``reconcileOpenSubmissions`` needs to know about a PR; null if it doesn't exist. */
export type PullRequestLookup = (
	prNumber: number
) => Promise<{ state: 'open' | 'closed'; merged: boolean; closed_at: string | null } | null>;

/**
 * Catch PRs that were merged or closed without the webhook reaching us, so their retention
 * clock starts anyway. Checks every submission still recorded as open that's at least a day
 * old. Returns how many it updated.
 */
export async function reconcileOpenSubmissions(
	lookup: PullRequestLookup,
	now: Date = new Date()
): Promise<number> {
	const dayAgo = now.getTime() - DAY_MS;
	let updated = 0;
	for (const record of submissions.values()) {
		if (CLOSED_STATES.has(record.status)) continue;
		if (new Date(record.createdAt).getTime() > dayAgo) continue;
		try {
			const pr = await lookup(record.prNumber);
			if (pr?.state !== 'closed') continue;
			updateStatus(record.uuid, pr.merged ? 'merged' : 'closed', pr.closed_at);
			updated++;
		} catch (err) {
			console.warn(`[Submissions] Couldn't check PR #${record.prNumber}:`, (err as Error).message);
		}
	}
	return updated;
}

/**
 * Clear the email and stored changes of submissions merged or closed more than
 * RETENTION_DAYS ago, in memory and in Postgres. Returns how many in-memory records it cleared.
 */
export async function pruneExpired(now: Date = new Date()): Promise<number> {
	const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
	let cleared = 0;
	for (const record of submissions.values()) {
		if (
			record.closedAt &&
			new Date(record.closedAt) < cutoff &&
			(record.email || record.changeData)
		) {
			record.email = undefined;
			record.changeData = undefined;
			cleared++;
		}
	}

	const pool = getPool();
	if (pool) {
		await ensureTablesOnce();
		await pool.query(
			`UPDATE submissions SET email = NULL, change_data = NULL
			 WHERE closed_at < $1 AND (email IS NOT NULL OR change_data IS NOT NULL)`,
			[cutoff.toISOString()]
		);
	}
	return cleared;
}

// --- Postgres persistence ---

async function persistSubmission(record: SubmissionRecord): Promise<void> {
	const pool = getPool();
	if (!pool) return;
	await ensureTablesOnce();
	await pool.query(
		`INSERT INTO submissions (uuid, pr_number, pr_url, created_at, status, change_data, email)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)
		 ON CONFLICT (uuid) DO UPDATE SET pr_number = $2, pr_url = $3, status = $5, change_data = $6,
		   email = COALESCE($7, submissions.email),
		   -- Tracking (a new submission, an amend or a revision) means it's open: no retention clock.
		   closed_at = NULL`,
		[record.uuid, record.prNumber, record.prUrl, record.createdAt, record.status, record.changeData || null, record.email || null]
	);
}

async function persistStatus(uuid: string, status: string, closedAt: string | null): Promise<void> {
	const pool = getPool();
	if (!pool) return;
	await ensureTablesOnce();
	// COALESCE keeps the first close time if the status is set to closed again.
	await pool.query(
		'UPDATE submissions SET status = $1, closed_at = CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE COALESCE(closed_at, $3::timestamptz) END WHERE uuid = $2',
		[status, uuid, closedAt]
	);
}

export async function loadFromDatabase(): Promise<void> {
	const pool = getPool();
	if (!pool) return;
	await ensureTablesOnce();
	const result = await pool.query(
		'SELECT uuid, pr_number, pr_url, created_at, status, change_data, email, closed_at FROM submissions'
	);
	for (const row of result.rows) {
		const record: SubmissionRecord = {
			uuid: row.uuid,
			prNumber: row.pr_number,
			prUrl: row.pr_url,
			createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
			status: row.status,
			changeData: row.change_data || undefined,
			email: row.email || undefined,
			closedAt: row.closed_at instanceof Date ? row.closed_at.toISOString() : row.closed_at || undefined
		};
		submissions.set(record.uuid, record);
		prNumberIndex.set(record.prNumber, record.uuid);
	}
}

// Load persisted data on module init. The retention job (submissionRetention.ts) runs
// reconcileOpenSubmissions and pruneExpired after this, then daily.
export const loaded = loadFromDatabase().catch((err) =>
	console.warn('Failed to load submissions:', (err as Error).message)
);
