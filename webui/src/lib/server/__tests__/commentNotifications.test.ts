/**
 * The "a reviewer commented" email (commentNotifications.ts): what it lists, batching, and
 * never repeating a comment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FeedbackItem } from '$lib/types/feedback';

const mocks = vi.hoisted(() => ({
	getPrFeedback: vi.fn(),
	invalidateFeedback: vi.fn(),
	getEmailByUuidFromDb: vi.fn(async (): Promise<string | undefined> => 'maker@example.com'),
	sendNewCommentsEmail: vi.fn(async () => {}),
	getOutcome: vi.fn(async (): Promise<any> => undefined)
}));

vi.mock('$env/dynamic/private', () => ({ env: { OFD_COMMENT_EMAIL_DELAY_MS: '1000' } }));
vi.mock('../db', () => ({ getPool: () => null, ensureTablesOnce: async () => {} }));
vi.mock('$lib/server/feedback', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/feedback')>()),
	getPrFeedback: mocks.getPrFeedback,
	invalidateFeedback: mocks.invalidateFeedback
}));
vi.mock('$lib/server/github', () => ({ githubGraphQL: vi.fn(), getFileTextAtRef: vi.fn() }));
vi.mock('$lib/server/submissionStore', () => ({
	getEmailByUuidFromDb: mocks.getEmailByUuidFromDb
}));
vi.mock('$lib/server/readToken', () => ({
	getReadToken: async () => 'app-token',
	webuiUrl: () => 'https://editor.example',
	submissionUrl: (n: number) => `https://editor.example/submissions/${n}`
}));
vi.mock('$lib/server/email', () => ({ sendNewCommentsEmail: mocks.sendNewCommentsEmail }));
vi.mock('$lib/server/prOutcomes', () => ({ getOutcome: mocks.getOutcome }));
import {
	itemsToNotify,
	notifyNewComments,
	scheduleCommentEmail
} from '$lib/server/commentNotifications';

let n = 1;
const item = (createdAt: string, over: Partial<FeedbackItem> = {}): FeedbackItem => ({
	id: `c${n++}`,
	kind: 'comment',
	source: 'maintainer',
	author: 'maintainer',
	body: 'Where is this from?',
	url: '',
	createdAt,
	outdated: false,
	...over
});
const feedback = (items: FeedbackItem[], over: object = {}) => ({
	pr: { state: 'open' },
	items,
	revisedAt: null,
	replies: [],
	...over
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getEmailByUuidFromDb.mockResolvedValue('maker@example.com');
	mocks.getOutcome.mockResolvedValue(undefined);
});

describe('itemsToNotify', () => {
	it('skips the AI review, answered or fixed items, and what was already emailed', () => {
		const old = item('2026-11-01T00:00:00Z');
		const aiItem = item('2026-11-03T00:00:00Z', { source: 'ai' });
		const answered = item('2026-11-03T00:00:00Z');
		const fresh = item('2026-11-03T00:00:00Z');
		const replies = [
			{ id: 'c99', body: '', url: '', createdAt: '2026-11-04T00:00:00Z', inReplyTo: answered.id }
		];
		expect(
			itemsToNotify([old, aiItem, answered, fresh], null, replies, '2026-11-02T00:00:00Z')
		).toEqual([fresh]);
		expect(itemsToNotify([old, fresh], '2026-11-05T00:00:00Z', [], null)).toEqual([]);
	});
});

describe('timestamps', () => {
	it("compares as times, so Postgres's milliseconds don't re-send the last comment", () => {
		const emailed = item('2026-11-28T10:00:05Z');
		expect(itemsToNotify([emailed], null, [], '2026-11-28T10:00:05.000Z')).toEqual([]);
		const later = item('2026-11-28T10:00:06Z');
		expect(itemsToNotify([emailed, later], null, [], '2026-11-28T10:00:05.000Z')).toEqual([later]);
	});
});

describe('notifyNewComments', () => {
	it('still emails a returned submission, but not a resubmitted or merged one', async () => {
		const closed = (over: object = {}) =>
			feedback([item('2026-11-12T00:00:00Z')], { pr: { state: 'closed', merged: false, ...over } });
		mocks.getPrFeedback.mockResolvedValue(closed());
		mocks.getOutcome.mockResolvedValue({ outcome: 'returned' });
		expect(await notifyNewComments(802, '', 'uuid')).toBe('sent');

		mocks.getPrFeedback.mockResolvedValue(closed());
		mocks.getOutcome.mockResolvedValue({ outcome: 'returned', supersededBy: 900 });
		expect(await notifyNewComments(803, '', 'uuid')).toBe('nothing');

		mocks.getPrFeedback.mockResolvedValue(closed({ merged: true }));
		expect(await notifyNewComments(804, '', 'uuid')).toBe('nothing');
		expect(mocks.sendNewCommentsEmail).toHaveBeenCalledTimes(1);
	});

	it('emails new comments once, linking the reply box', async () => {
		const first = item('2026-11-10T00:00:00Z');
		mocks.getPrFeedback.mockResolvedValue(feedback([first]));
		expect(await notifyNewComments(800, 'https://github.com/o/r/pull/800', 'uuid')).toBe('sent');
		expect(mocks.sendNewCommentsEmail).toHaveBeenCalledWith(
			'maker@example.com',
			800,
			'https://github.com/o/r/pull/800',
			[first],
			'https://editor.example/submissions/800'
		);
		// The same comment again: nothing new.
		expect(await notifyNewComments(800, '', 'uuid')).toBe('nothing');

		const second = item('2026-11-11T00:00:00Z');
		mocks.getPrFeedback.mockResolvedValue(feedback([first, second]));
		expect(await notifyNewComments(800, '', 'uuid')).toBe('sent');
		expect(mocks.sendNewCommentsEmail).toHaveBeenLastCalledWith(
			'maker@example.com',
			800,
			'',
			[second],
			'https://editor.example/submissions/800'
		);
	});

	it('sends nothing without an email, or for a closed PR', async () => {
		mocks.getEmailByUuidFromDb.mockResolvedValueOnce(undefined);
		expect(await notifyNewComments(801, '', 'uuid')).toBe('no-email');
		mocks.getPrFeedback.mockResolvedValue(
			feedback([item('2026-11-10T00:00:00Z')], { pr: { state: 'closed' } })
		);
		expect(await notifyNewComments(801, '', 'uuid')).toBe('nothing');
		expect(mocks.sendNewCommentsEmail).not.toHaveBeenCalled();
	});
});

describe('scheduleCommentEmail', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('batches comments into one email once the PR is quiet', async () => {
		mocks.getPrFeedback.mockResolvedValue(
			feedback([item('2026-11-20T00:00:00Z'), item('2026-11-20T00:01:00Z')])
		);
		scheduleCommentEmail(802, '', 'uuid');
		await vi.advanceTimersByTimeAsync(600);
		scheduleCommentEmail(802, '', 'uuid');
		await vi.advanceTimersByTimeAsync(600);
		expect(mocks.sendNewCommentsEmail).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(600);
		expect(mocks.sendNewCommentsEmail).toHaveBeenCalledTimes(1);
		expect((mocks.sendNewCommentsEmail.mock.calls[0] as any[])[3]).toHaveLength(2);
	});
});
