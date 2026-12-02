import { describe, it, expect, vi, afterEach } from 'vitest';

/** The in-memory submission records (submissionStore.ts); no DATABASE_URL in tests. */
vi.mock('../db', () => ({ getPool: () => null, ensureTablesOnce: async () => {} }));

import {
	trackSubmission,
	getSubmission,
	getEmailByUuid,
	updateStatus,
	pruneExpired,
	reconcileOpenSubmissions,
	RETENTION_DAYS
} from '../submissionStore';

const DAY_MS = 24 * 60 * 60 * 1000;
let n = 0;

function submit(): string {
	const uuid = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
	trackSubmission(
		uuid,
		1000 + n,
		`https://example.com/pull/${1000 + n}`,
		'{"changes":[]}',
		'a@example.com'
	);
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

	it('counts returned and rejected PRs as closed', () => {
		const returned = submit();
		const rejected = submit();
		updateStatus(returned, 'returned');
		updateStatus(rejected, 'rejected');
		expect(getSubmission(returned)?.closedAt).toBeDefined();
		expect(getSubmission(rejected)?.closedAt).toBeDefined();
	});

	it('stops the clock when a returned submission is revised', () => {
		const uuid = submit();
		updateStatus(uuid, 'returned');
		const pr = getSubmission(uuid)!;
		trackSubmission(uuid, pr.prNumber, pr.prUrl, '{"changes":[]}');
		expect(getSubmission(uuid)?.status).toBe('open');
		expect(getSubmission(uuid)?.closedAt).toBeUndefined();
		expect(getSubmission(uuid)?.email).toBe('a@example.com');
	});

	it("uses GitHub's close time when it's known", () => {
		const uuid = submit();
		updateStatus(uuid, 'closed', '2026-03-01T10:00:00Z');
		expect(getSubmission(uuid)?.closedAt).toBe('2026-03-01T10:00:00Z');
	});

	it('stops the clock when the PR is reopened', () => {
		const uuid = submit();
		updateStatus(uuid, 'closed');
		updateStatus(uuid, 'open');
		expect(getSubmission(uuid)?.status).toBe('open');
		expect(getSubmission(uuid)?.closedAt).toBeUndefined();
	});

	it('catches PRs closed without the webhook reaching us', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		const merged = submit();
		const stillOpen = submit();
		const prOf = (uuid: string) => getSubmission(uuid)!.prNumber;
		vi.setSystemTime(new Date('2026-01-03T00:00:00Z'));
		const tooNew = submit();

		const asked: number[] = [];
		const updated = await reconcileOpenSubmissions(async (n) => {
			asked.push(n);
			return n === prOf(merged)
				? { state: 'closed', merged: true, closed_at: '2026-01-02T12:00:00Z' }
				: { state: 'open', merged: false, closed_at: null };
		});

		expect(updated).toBe(1);
		expect(getSubmission(merged)?.status).toBe('merged');
		expect(getSubmission(merged)?.closedAt).toBe('2026-01-02T12:00:00Z');
		expect(getSubmission(stillOpen)?.status).toBe('open');
		// Submissions less than a day old aren't looked up.
		expect(asked).not.toContain(prOf(tooNew));
	});
});

describe('trackSubmission', () => {
	it('keeps the stored email when an amend re-tracks the submission without one', () => {
		trackSubmission('u-1', 1, 'https://x/pull/1', '{}', 'maker@example.com');
		trackSubmission('u-1', 1, 'https://x/pull/1', '{"changes":[]}', undefined);
		expect(getEmailByUuid('u-1')).toBe('maker@example.com');
	});
});
