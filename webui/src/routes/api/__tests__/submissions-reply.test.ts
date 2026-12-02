/**
 * /api/submissions/[pr]/reply: who may write back, what is posted, and where.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	loadSubmissionContext: vi.fn(),
	getPrFeedback: vi.fn(),
	invalidateFeedback: vi.fn(),
	postReply: vi.fn(async () => {}),
	getInstallationToken: vi.fn(async () => 'app-token'),
	getGitHubToken: vi.fn((): string | undefined => 'user-token'),
	refund: vi.fn(),
	takeRateLimits: vi.fn((): any => ({ allowed: true, refund: mocks.refund })),
	previewFor: vi.fn(() => null as unknown)
}));

vi.mock('$env/dynamic/private', () => ({
	env: { GITHUB_UPSTREAM_OWNER: 'o', GITHUB_UPSTREAM_REPO: 'r' }
}));
vi.mock('$lib/server/anonBot', () => ({
	isAnonBotEnabled: () => true,
	extractUuidFromBody: () => null
}));
vi.mock('$lib/server/submissionContext', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/submissionContext')>()),
	loadSubmissionContext: mocks.loadSubmissionContext
}));
vi.mock('$lib/server/feedback', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/feedback')>()),
	getPrFeedback: mocks.getPrFeedback,
	invalidateFeedback: mocks.invalidateFeedback
}));
vi.mock('$lib/server/contributorReplies', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/contributorReplies')>()),
	postReply: mocks.postReply
}));
vi.mock('$lib/server/githubApp', () => ({ getInstallationToken: mocks.getInstallationToken }));
vi.mock('$lib/server/auth', () => ({ getGitHubToken: mocks.getGitHubToken }));
vi.mock('$lib/server/rateLimit', () => ({ takeRateLimits: mocks.takeRateLimits }));
vi.mock('$lib/server/devFixtures', () => ({ previewFor: mocks.previewFor }));
vi.mock('@sveltejs/kit', () => ({
	json: (data: any, init?: { status?: number }) => ({ status: init?.status ?? 200, body: data })
}));

import { POST } from '../submissions/[pr]/reply/+server';

const openPr = { merged: false, state: 'open', author: 'ofd-anon-pr-bot' };
function context(over: { pr?: object; outcome?: object; access?: object } = {}) {
	return {
		token: 'read-token',
		pr: { ...openPr, ...over.pr },
		outcome: over.outcome,
		access: { kind: 'bot', isSubmitter: true, isMaintainer: false, allowed: true, ...over.access }
	};
}

function call(body: unknown) {
	return POST({
		params: { pr: '900' },
		cookies: {},
		request: { json: async () => body },
		getClientAddress: () => '127.0.0.1'
	} as any) as Promise<any>;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.loadSubmissionContext.mockResolvedValue(context());
	mocks.takeRateLimits.mockReturnValue({ allowed: true, refund: mocks.refund });
	mocks.refund.mockClear();
	mocks.previewFor.mockReturnValue(null);
});

describe('POST /api/submissions/[pr]/reply', () => {
	it('posts a general reply as the bot, masked', async () => {
		const res = await call({ text: 'This is shit, sorry @maint' });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ ok: true, censored: true });
		expect(mocks.postReply).toHaveBeenCalledWith({
			token: 'app-token',
			prNumber: 900,
			text: 'This is s***, sorry @​maint',
			replyTo: null
		});
		expect(mocks.invalidateFeedback).toHaveBeenCalledWith(900);
	});

	it('answers an open feedback item, and refuses one that is gone', async () => {
		const item = { id: 't5', kind: 'inline' };
		mocks.getPrFeedback.mockResolvedValue({ items: [item] });
		expect((await call({ text: 'Yes', replyTo: 't5' })).status).toBe(200);
		expect(mocks.postReply).toHaveBeenCalledWith(expect.objectContaining({ replyTo: item }));

		const gone = await call({ text: 'Yes', replyTo: 't6' });
		expect(gone.status).toBe(409);
		expect(mocks.postReply).toHaveBeenCalledTimes(1);
	});

	it('posts with the author’s own token on a fork PR', async () => {
		mocks.loadSubmissionContext.mockResolvedValue(
			context({ access: { kind: 'fork' }, pr: { author: 'alice' } })
		);
		await call({ text: 'Hi' });
		expect(mocks.postReply).toHaveBeenCalledWith(expect.objectContaining({ token: 'user-token' }));
		expect(mocks.getInstallationToken).not.toHaveBeenCalled();
	});

	it('is only for the submitter, while the submission is open or returned', async () => {
		mocks.loadSubmissionContext.mockResolvedValue(context({ access: { isSubmitter: false } }));
		const stranger = await call({ text: 'Hi' });
		expect(stranger.status).toBe(401);
		expect(stranger.body.reply.signIn).toBe('simplyprint');

		mocks.loadSubmissionContext.mockResolvedValue(
			context({ pr: { merged: true, state: 'closed' } })
		);
		expect((await call({ text: 'Hi' })).status).toBe(403);

		mocks.loadSubmissionContext.mockResolvedValue(
			context({ pr: { state: 'closed' }, outcome: { outcome: 'rejected' } })
		);
		expect((await call({ text: 'Hi' })).status).toBe(403);

		mocks.loadSubmissionContext.mockResolvedValue(
			context({ pr: { state: 'closed' }, outcome: { outcome: 'returned', supersededBy: 901 } })
		);
		expect((await call({ text: 'Hi' })).status).toBe(403);

		mocks.loadSubmissionContext.mockResolvedValue(
			context({ pr: { state: 'closed' }, outcome: { outcome: 'returned' } })
		);
		expect((await call({ text: 'Hi' })).status).toBe(200);
		expect(mocks.postReply).toHaveBeenCalledTimes(1);
	});

	it('rejects empty, oversized and preview replies, and rate-limits', async () => {
		expect((await call({ text: '  ' })).status).toBe(400);
		expect((await call({ text: 'x'.repeat(4001) })).status).toBe(400);
		expect((await call({ text: 'Hi', replyTo: 5 })).status).toBe(400);

		mocks.takeRateLimits.mockReturnValue({ allowed: false, retryAfterMs: 1000 });
		expect((await call({ text: 'Hi' })).status).toBe(429);
		mocks.takeRateLimits.mockReturnValue({ allowed: true, refund: mocks.refund });

		mocks.previewFor.mockReturnValue({});
		expect((await call({ text: 'Hi' })).status).toBe(403);
		expect(mocks.postReply).not.toHaveBeenCalled();
	});

	it('gives the rate-limit slots back when nothing was posted', async () => {
		mocks.postReply.mockRejectedValueOnce(new Error('GitHub is down'));
		expect((await call({ text: 'Hi' })).status).toBe(502);
		expect(mocks.refund).toHaveBeenCalledTimes(1);
		expect((await call({ text: 'Hi' })).status).toBe(200);
		expect(mocks.refund).toHaveBeenCalledTimes(1);
	});
});
