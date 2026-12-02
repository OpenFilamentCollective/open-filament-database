/**
 * Writing back to the reviewer (contributorReplies.ts) and the word filter (moderation.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	createIssueComment: vi.fn(async () => {}),
	replyToReviewComment: vi.fn(async () => {})
}));

vi.mock('$env/dynamic/private', () => ({
	env: { GITHUB_UPSTREAM_OWNER: 'o', GITHUB_UPSTREAM_REPO: 'r' }
}));
vi.mock('$lib/server/github', () => ({
	createIssueComment: mocks.createIssueComment,
	replyToReviewComment: mocks.replyToReviewComment,
	githubGraphQL: vi.fn(),
	getFileTextAtRef: vi.fn()
}));

import { censorText } from '$lib/server/moderation';
import {
	MAX_REPLY_LENGTH,
	formatReply,
	postReply,
	sanitizeReply
} from '$lib/server/contributorReplies';
import { parseReplyMarker } from '$lib/server/feedback';
import type { FeedbackItem } from '$lib/types/feedback';

const item = (over: Partial<FeedbackItem> = {}): FeedbackItem => ({
	id: 'c42',
	kind: 'comment',
	source: 'maintainer',
	author: 'maintainer',
	body: 'Where does this\nvalue come from?',
	url: 'https://github.com/o/r/pull/1#issuecomment-42',
	createdAt: '2026-11-01T00:00:00Z',
	outdated: false,
	...over
});

beforeEach(() => vi.clearAllMocks());

describe('censorText', () => {
	it('masks profanity, keeping the first letter', () => {
		expect(censorText('this is shit')).toEqual({ text: 'this is s***', censored: true });
	});

	it('catches leetspeak', () => {
		const out = censorText('what a sh1t value');
		expect(out.censored).toBe(true);
		expect(out.text).not.toContain('sh1t');
	});

	it('leaves clean text and innocent words alone', () => {
		for (const text of [
			'PLA+ from Scunthorpe',
			'The assessment was classic',
			'Spool weight 1 kg'
		]) {
			expect(censorText(text)).toEqual({ text, censored: false });
		}
	});
});

describe('sanitizeReply', () => {
	it('rejects non-strings and blank text', () => {
		expect(sanitizeReply(undefined)).toBeNull();
		expect(sanitizeReply(42)).toBeNull();
		expect(sanitizeReply('   \n ')).toBeNull();
	});

	it('strips comment delimiters so markers cannot be forged or hidden', () => {
		const out = sanitizeReply('<!-- ofd-revision -->\nhi <!<!---->-- there -->')!;
		expect(out.text).not.toContain('<!--');
		expect(out.text).not.toContain('-->');
		expect(parseReplyMarker(out.text)).toBeNull();
	});

	it('stops mentions, normalises newlines and caps the length', () => {
		expect(sanitizeReply('ping @maintainer\r\nthanks')!.text).toBe('ping @​maintainer\nthanks');
		expect(sanitizeReply('x'.repeat(MAX_REPLY_LENGTH + 50))!.text).toHaveLength(MAX_REPLY_LENGTH);
	});

	it('masks bad words and says so', () => {
		expect(sanitizeReply('this is shit')).toEqual({ text: 'this is s***', censored: true });
	});
});

describe('formatReply', () => {
	it('marks a general reply', () => {
		const body = formatReply('Is anything else missing?');
		expect(parseReplyMarker(body)).toEqual({ inReplyTo: null });
		expect(body).toContain('Reply from the contributor');
		expect(body.endsWith('Is anything else missing?')).toBe(true);
	});

	it('quotes the item it answers outside a thread', () => {
		const body = formatReply('From the label.', item());
		expect(parseReplyMarker(body)).toEqual({ inReplyTo: 'c42' });
		expect(body).toContain(
			'> In reply to [maintainer](https://github.com/o/r/pull/1#issuecomment-42): Where does this value come from?'
		);
	});

	it("can't be hidden by a lone <!-- in the reviewer's text", () => {
		const body = formatReply('My answer.', item({ body: 'Check this <!-- TODO later' }));
		expect(body.split('\n').find((l) => l.startsWith('> In reply to'))).not.toContain('<!--');
		expect(body.endsWith('My answer.')).toBe(true);
	});

	it('needs no quote inside a review thread', () => {
		const body = formatReply('Yes.', item({ id: 't7', kind: 'inline' }));
		expect(parseReplyMarker(body)).toEqual({ inReplyTo: 't7' });
		expect(body).not.toContain('In reply to');
	});
});

describe('postReply', () => {
	it('answers an inline comment in its thread', async () => {
		await postReply({
			token: 't',
			prNumber: 5,
			text: 'Yes.',
			replyTo: item({ id: 't7', kind: 'inline' })
		});
		expect(mocks.replyToReviewComment).toHaveBeenCalledWith(
			't',
			'o',
			'r',
			5,
			7,
			expect.stringContaining('Yes.')
		);
		expect(mocks.createIssueComment).not.toHaveBeenCalled();
	});

	it('answers a follow-up in its thread root, naming the follow-up', async () => {
		// GitHub only takes replies on a thread's first comment.
		await postReply({
			token: 't',
			prNumber: 5,
			text: 'It is the brand name.',
			replyTo: item({ id: 't12', kind: 'inline', thread: 't10' })
		});
		const call = mocks.replyToReviewComment.mock.calls[0] as unknown[];
		expect(call[4]).toBe(10);
		expect(parseReplyMarker(call[5] as string)).toEqual({ inReplyTo: 't12' });
	});

	it('posts anything else as a conversation comment', async () => {
		await postReply({
			token: 't',
			prNumber: 5,
			text: 'Hi',
			replyTo: item({ id: 'r3', kind: 'review' })
		});
		await postReply({ token: 't', prNumber: 5, text: 'Hi' });
		expect(mocks.createIssueComment).toHaveBeenCalledTimes(2);
		expect(mocks.replyToReviewComment).not.toHaveBeenCalled();
	});
});
