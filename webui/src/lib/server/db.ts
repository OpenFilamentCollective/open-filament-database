/**
 * Postgres connection pool for persistent storage.
 * Used by submissionStore.
 *
 * Requires DATABASE_URL env var. If not set, returns null
 * and stores fall back to in-memory only (no persistence).
 */
import pg from 'pg';
import { env as privateEnv } from '$env/dynamic/private';

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool | null {
	if (pool) return pool;
	if (!privateEnv.DATABASE_URL) return null;

	pool = new Pool({
		connectionString: privateEnv.DATABASE_URL,
		ssl: privateEnv.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
		max: 5,
		idleTimeoutMillis: 30_000
	});

	pool.on('error', (err) => {
		console.error('Unexpected Postgres pool error:', err.message);
	});

	return pool;
}

/**
 * Run table creation if tables don't exist.
 * Called once on first access from each store.
 */
export async function ensureTables(): Promise<void> {
	const p = getPool();
	if (!p) return;

	await p.query(`
		CREATE TABLE IF NOT EXISTS submissions (
			uuid TEXT PRIMARY KEY,
			pr_number INTEGER NOT NULL,
			pr_url TEXT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			status TEXT NOT NULL DEFAULT 'open',
			change_data TEXT,
			email TEXT
		)
	`);

	// Migration: add email column if table already existed without it
	await p.query(`
		ALTER TABLE submissions ADD COLUMN IF NOT EXISTS email TEXT
	`);

	// Migration: when the PR was merged or closed, which starts the retention clock
	// (submissionStore.pruneExpired). Rows closed before this column existed get their
	// submission time, the earliest the PR can have closed, so none is kept longer.
	await p.query(`
		ALTER TABLE submissions ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ
	`);
	await p.query(`
		UPDATE submissions SET closed_at = created_at
		WHERE closed_at IS NULL AND status IN ('merged', 'closed', 'returned', 'rejected')
	`);

	// How a web-editor PR ended up (returned for changes, rejected, …), keyed by PR number
	// so fork PRs without a submission record are covered too. See prOutcomes.ts.
	await p.query(`
		CREATE TABLE IF NOT EXISTS pr_outcomes (
			pr_number INTEGER PRIMARY KEY,
			outcome TEXT NOT NULL,
			reason TEXT,
			closed_by TEXT,
			feedback_count INTEGER NOT NULL DEFAULT 0,
			notified TEXT,
			superseded_by INTEGER,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)
	`);

	// The newest review comment each contributor has been emailed about, so the "a reviewer
	// commented" email never repeats one. See commentNotifications.ts.
	await p.query(`
		CREATE TABLE IF NOT EXISTS comment_notifications (
			pr_number INTEGER PRIMARY KEY,
			notified_at TIMESTAMPTZ NOT NULL
		)
	`);
}

let tablesReady = false;

export async function ensureTablesOnce(): Promise<void> {
	if (tablesReady) return;
	await ensureTables();
	tablesReady = true;
}
