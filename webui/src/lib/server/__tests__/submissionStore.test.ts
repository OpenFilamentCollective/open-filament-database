import { describe, it, expect, vi, afterEach } from 'vitest';

// In-memory only: no Postgres in unit tests.
vi.mock('../db', () => ({ getPool: () => null, ensureTablesOnce: async () => {} }));

import {
	trackSubmission,
	getSubmission,
	updateStatus,
	pruneExpired,
	RETENTION_DAYS
} from '../submissionStore';

const DAY_MS = 24 * 60 * 60 * 1000;
let n = 0;

function submit(): string {
	const uuid = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
	trackSubmission(uuid, 1000 + n, `https://example.com/pull/${1000 + n}`, '{"changes":[]}', 'a@example.com');
	return uuid;
}

describe('submission retention', () => {
	afterEach(() => vi.useRealTimers());

	it('keeps the email and changes of open submissions', async () => {
		const uuid = submit();
		await pruneExpired(new Date(Date.now() + 10 * RETENTION_DAYS * DAY_MS));
		expect(getSubmission(uuid)?.email).toBe('a@example.com');
		expect(getSubmission(uuid)?.changeData).toBeDefined();
	});

	it('keeps them until the retention period after closing has passed', async () => {
		const uuid = submit();
		updateStatus(uuid, 'merged');
		const closedAt = new Date(getSubmission(uuid)!.closedAt!);

		await pruneExpired(new Date(closedAt.getTime() + (RETENTION_DAYS - 1) * DAY_MS));
		expect(getSubmission(uuid)?.email).toBe('a@example.com');

		await pruneExpired(new Date(closedAt.getTime() + (RETENTION_DAYS + 1) * DAY_MS));
		expect(getSubmission(uuid)?.email).toBeUndefined();
		expect(getSubmission(uuid)?.changeData).toBeUndefined();
		// The record itself stays, so status lookups still work.
		expect(getSubmission(uuid)?.status).toBe('merged');
	});

	it('starts the clock at the first close', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		const uuid = submit();
		updateStatus(uuid, 'closed');
		vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
		updateStatus(uuid, 'closed');
		expect(getSubmission(uuid)?.closedAt).toBe('2026-01-01T00:00:00.000Z');
	});

	it('stops the clock when a reviewer asks for changes', () => {
		const uuid = submit();
		updateStatus(uuid, 'closed');
		updateStatus(uuid, 'changes_requested');
		expect(getSubmission(uuid)?.closedAt).toBeUndefined();
	});
});
