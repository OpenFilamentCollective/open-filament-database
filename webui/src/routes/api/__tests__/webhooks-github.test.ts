/**
 * Tests for the GitHub webhook receiver (/api/webhooks/github): merged, closed web-editor
 * PRs (classified later by closeOutcome.ts), reopened, changes-requested reviews, and new
 * comments (the batched comment email, commentNotifications.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	verifyGitHubSignature: vi.fn(() => true),
	sendWebhook: vi.fn(async () => {}),
	getUuidByPrNumber: vi.fn((): string | undefined => undefined),
	getEmailByUuidFromDb: vi.fn(async (): Promise<string | undefined> => undefined),
	updateStatus: vi.fn(),
	sendMergedEmail: vi.fn(async () => {}),
	sendClosedEmail: vi.fn(async () => {}),
	sendChangesRequestedEmail: vi.fn(async () => {}),
	getInstallationToken: vi.fn(async () => 'app-token'),
	deleteBranch: vi.fn(async () => {}),
	handleWebEditorClose: vi.fn(async () => null),
	setOutcome: vi.fn(async () => ({})),
	getPrFeedback: vi.fn(async () => null),
	invalidateFeedback: vi.fn(),
	scheduleCommentEmail: vi.fn(),
	cancelCommentEmail: vi.fn(),
	markNotified: vi.fn(async () => {})
}));

vi.mock('$lib/server/webhooks', () => ({
	verifyGitHubSignature: mocks.verifyGitHubSignature,
	sendWebhook: mocks.sendWebhook
}));
vi.mock('$lib/server/submissionStore', () => ({
	getUuidByPrNumber: mocks.getUuidByPrNumber,
	getEmailByUuidFromDb: mocks.getEmailByUuidFromDb,
	updateStatus: mocks.updateStatus
}));
vi.mock('$lib/server/email', () => ({
	sendMergedEmail: mocks.sendMergedEmail,
	sendClosedEmail: mocks.sendClosedEmail,
	sendChangesRequestedEmail: mocks.sendChangesRequestedEmail
}));
vi.mock('$lib/server/githubApp', () => ({ getInstallationToken: mocks.getInstallationToken }));
vi.mock('$lib/server/github', () => ({ deleteBranch: mocks.deleteBranch }));
vi.mock('$lib/server/closeOutcome', () => ({ handleWebEditorClose: mocks.handleWebEditorClose }));
vi.mock('$lib/server/prOutcomes', () => ({ setOutcome: mocks.setOutcome }));
vi.mock('$lib/server/commentNotifications', async (importOriginal) => ({
	newestAt: (await importOriginal<typeof import('$lib/server/commentNotifications')>()).newestAt,
	scheduleCommentEmail: mocks.scheduleCommentEmail,
	cancelCommentEmail: mocks.cancelCommentEmail,
	markNotified: mocks.markNotified
}));
vi.mock('$lib/server/feedback', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/feedback')>()),
	getPrFeedback: mocks.getPrFeedback,
	invalidateFeedback: mocks.invalidateFeedback
}));
vi.mock('$lib/server/readToken', () => ({
	getReadToken: vi.fn(async () => 'app-token'),
	webuiUrl: () => 'https://editor.example',
	submissionUrl: (n: number) => `https://editor.example/submissions/${n}`
}));
vi.mock('@sveltejs/kit', () => ({
	json: (data: any, init?: { status?: number }) => ({ status: init?.status ?? 200, body: data })
}));

import { POST } from '../webhooks/github/+server';

const UUID = '4df9035c-eff0-4bfc-b4df-4c109ec197cc';

function call(event: string, payload: unknown): Promise<any> {
	const raw = JSON.stringify(payload);
	const request = {
		text: async () => raw,
		headers: { get: (name: string) => (name === 'x-github-event' ? event : 'sha256=x') }
	};
	return POST({ request } as any) as any;
}

function prPayload(
	action: string,
	pr: Record<string, unknown>,
	sender = { login: 'maintainer', type: 'User' }
) {
	return {
		action,
		sender,
		pull_request: {
			number: 827,
			html_url: 'https://github.com/o/r/pull/827',
			body: `<!-- ofd-submission-uuid: ${UUID} -->\nSubmitted`,
			merged: false,
			user: { login: 'ofd-anon-pr-bot', type: 'Bot' },
			head: { ref: `ofd-anon-${UUID}` },
			...pr
		}
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	for (const fn of Object.values(mocks)) fn.mockClear();
	mocks.verifyGitHubSignature.mockReturnValue(true);
});
afterEach(() => {
	vi.useRealTimers();
});

describe('POST /api/webhooks/github', () => {
	it('rejects a bad signature', async () => {
		mocks.verifyGitHubSignature.mockReturnValueOnce(false);
		const res = await call('pull_request', prPayload('closed', {}));
		expect(res.status).toBe(401);
	});

	it('a closed web-editor PR is classified inline, after the settle delay', async () => {
		mocks.handleWebEditorClose.mockResolvedValueOnce({ outcome: 'rejected' } as any);
		const pending = call('pull_request', prPayload('closed', {}));
		// Nothing is decided (or emailed) until the closing comment has had time to land.
		await vi.advanceTimersByTimeAsync(2_000);
		expect(mocks.handleWebEditorClose).not.toHaveBeenCalled();
		expect(mocks.sendClosedEmail).not.toHaveBeenCalled();
		expect(mocks.updateStatus).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1_000);
		const res = await pending;
		// The response waits for the classification, so a restart can't drop it.
		expect(res.body).toMatchObject({ event: 'closed', outcome: 'rejected', uuid: UUID });
		expect(mocks.handleWebEditorClose).toHaveBeenCalledWith(
			{
				number: 827,
				html_url: 'https://github.com/o/r/pull/827',
				head_ref: `ofd-anon-${UUID}`,
				head_owner: null,
				author: 'ofd-anon-pr-bot',
				authorIsBot: true
			},
			{ login: 'maintainer', isBot: false },
			UUID
		);
		// Not returned: the bot's branch is cleaned up; its commits stay under refs/pull/<n>/head.
		await vi.runAllTimersAsync();
		expect(mocks.deleteBranch).toHaveBeenCalledWith(
			'app-token',
			'TestOwner',
			'test-repo',
			`ofd-anon-${UUID}`
		);
	});

	it('a returned bot PR keeps its branch, so a maintainer can still reopen it', async () => {
		mocks.handleWebEditorClose.mockResolvedValueOnce({ outcome: 'returned' } as any);
		const pending = call('pull_request', prPayload('closed', {}));
		await vi.runAllTimersAsync();
		expect((await pending).body).toMatchObject({ outcome: 'returned' });
		expect(mocks.deleteBranch).not.toHaveBeenCalled();
	});

	it('reports a failed classification so the delivery can be redelivered', async () => {
		mocks.handleWebEditorClose.mockResolvedValueOnce(null);
		const pending = call('pull_request', prPayload('closed', {}));
		await vi.runAllTimersAsync();
		expect((await pending).status).toBe(500);
		expect(mocks.deleteBranch).not.toHaveBeenCalled();
	});

	it('covers fork PRs without a UUID marker (#820)', async () => {
		mocks.handleWebEditorClose.mockResolvedValueOnce({ outcome: 'returned' } as any);
		const pending = call(
			'pull_request',
			prPayload('closed', {
				number: 820,
				body: 'Updated colors',
				user: { login: 'contributor', type: 'User' },
				head: { ref: 'ofd-changes-1793377165446', repo: { owner: { login: 'contributor' } } }
			})
		);
		await vi.runAllTimersAsync();
		await pending;
		expect(mocks.handleWebEditorClose).toHaveBeenCalledWith(
			expect.objectContaining({
				number: 820,
				author: 'contributor',
				authorIsBot: false,
				head_owner: 'contributor'
			}),
			{ login: 'maintainer', isBot: false },
			null
		);
	});

	it('treats an ofd-anon-* branch on a fork as an ordinary PR', async () => {
		const res = await call(
			'pull_request',
			prPayload('closed', { head: { ref: 'ofd-anon-test', repo: { owner: { login: 'someone' } } } })
		);
		await vi.runAllTimersAsync();
		expect(res.body).toMatchObject({ ok: true });
		expect(mocks.handleWebEditorClose).not.toHaveBeenCalled();
		expect(mocks.deleteBranch).not.toHaveBeenCalled();
	});

	it('merged: status, webhook and email as before, no classification', async () => {
		mocks.getEmailByUuidFromDb.mockResolvedValueOnce('maker@example.com');
		const res = await call('pull_request', prPayload('closed', { merged: true }));
		expect(res.body).toMatchObject({ event: 'merged', uuid: UUID });
		expect(mocks.updateStatus).toHaveBeenCalledWith(UUID, 'merged');
		expect(mocks.sendWebhook).toHaveBeenCalledWith(
			expect.objectContaining({ event: 'merged', uuid: UUID })
		);
		await vi.runAllTimersAsync();
		expect(mocks.sendMergedEmail).toHaveBeenCalledWith(
			'maker@example.com',
			827,
			'https://github.com/o/r/pull/827',
			'https://editor.example/submissions/827'
		);
		expect(mocks.handleWebEditorClose).not.toHaveBeenCalled();
	});

	it('ignores closes of PRs the web editor did not open', async () => {
		const res = await call(
			'pull_request',
			prPayload('closed', { body: 'manual', head: { ref: 'more_fields' } })
		);
		expect(res.body).toEqual({ ok: true });
		await vi.runAllTimersAsync();
		expect(mocks.handleWebEditorClose).not.toHaveBeenCalled();
	});

	it('reopened: back to open', async () => {
		const res = await call('pull_request', prPayload('reopened', {}));
		expect(res.body).toMatchObject({ event: 'reopened' });
		expect(mocks.updateStatus).toHaveBeenCalledWith(UUID, 'open');
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			prNumber: 827,
			outcome: 'open',
			feedbackCount: 0
		});
	});

	it('changes requested: emails the review, every feedback item and the fix link', async () => {
		mocks.getEmailByUuidFromDb.mockResolvedValueOnce('maker@example.com');
		mocks.getPrFeedback.mockResolvedValueOnce({
			items: [
				{
					id: 'c1',
					kind: 'comment',
					source: 'maintainer',
					author: 'maintainer',
					body: 'Fix the name.',
					url: '',
					createdAt: '2026-11-02T10:00:00Z',
					outdated: false
				}
			]
		} as any);
		const { pull_request } = prPayload('submitted', {});
		const res = await call('pull_request_review', {
			action: 'submitted',
			review: { state: 'changes_requested', body: 'A few things' },
			pull_request
		});
		expect(res.body).toMatchObject({ event: 'changes_requested', uuid: UUID });
		expect(mocks.updateStatus).toHaveBeenCalledWith(UUID, 'changes_requested');
		await vi.runAllTimersAsync();
		expect(mocks.sendChangesRequestedEmail).toHaveBeenCalledWith(
			'maker@example.com',
			827,
			'https://github.com/o/r/pull/827',
			'A few things',
			[expect.objectContaining({ body: 'Fix the name.' })],
			'https://editor.example/submissions/827'
		);
		// It lists every comment, so no comment email repeats them.
		expect(mocks.cancelCommentEmail).toHaveBeenCalledWith(827);
		expect(mocks.markNotified).toHaveBeenCalledWith(827, '2026-11-02T10:00:00Z');
	});

	it('an edited or dismissed changes-requested review does not email again', async () => {
		const { pull_request } = prPayload('submitted', {});
		for (const action of ['edited', 'dismissed']) {
			await call('pull_request_review', {
				action,
				review: { state: 'changes_requested', body: 'A few things (typo fixed)' },
				pull_request
			});
		}
		await vi.runAllTimersAsync();
		expect(mocks.updateStatus).not.toHaveBeenCalled();
		expect(mocks.sendChangesRequestedEmail).not.toHaveBeenCalled();
	});

	it('a comment-only review from a person schedules the comment email', async () => {
		const { pull_request } = prPayload('submitted', {});
		const res = await call('pull_request_review', {
			action: 'submitted',
			review: { state: 'commented', body: '', user: { login: 'maintainer', type: 'User' } },
			pull_request
		});
		expect(res.body).toMatchObject({ event: 'comment', uuid: UUID });
		expect(mocks.scheduleCommentEmail).toHaveBeenCalledWith(827, 'https://github.com/o/r/pull/827', UUID);
		expect(mocks.updateStatus).not.toHaveBeenCalled();
	});

	it('a bot review, or an edited one, sends nothing', async () => {
		const { pull_request } = prPayload('submitted', {});
		await call('pull_request_review', {
			action: 'submitted',
			review: { state: 'commented', user: { login: 'github-actions', type: 'Bot' } },
			pull_request
		});
		await call('pull_request_review', {
			action: 'edited',
			review: { state: 'commented', user: { login: 'maintainer', type: 'User' } },
			pull_request
		});
		expect(mocks.scheduleCommentEmail).not.toHaveBeenCalled();
	});

	it('a new conversation comment on a PR schedules the comment email', async () => {
		const issue = {
			number: 827,
			body: `<!-- ofd-submission-uuid: ${UUID} -->\nSubmitted`,
			html_url: 'https://github.com/o/r/pull/827',
			pull_request: { html_url: 'https://github.com/o/r/pull/827' }
		};
		const res = await call('issue_comment', {
			action: 'created',
			issue,
			comment: { user: { login: 'maintainer', type: 'User' } }
		});
		expect(res.body).toMatchObject({ event: 'comment', uuid: UUID });
		expect(mocks.invalidateFeedback).toHaveBeenCalledWith(827);
		expect(mocks.scheduleCommentEmail).toHaveBeenCalledWith(827, 'https://github.com/o/r/pull/827', UUID);

		// Not for the bot's own comments (replies, notices), edits, or plain issues.
		await call('issue_comment', { action: 'created', issue, comment: { user: { type: 'Bot' } } });
		await call('issue_comment', { action: 'edited', issue, comment: { user: { type: 'User' } } });
		await call('issue_comment', {
			action: 'created',
			issue: { ...issue, pull_request: undefined },
			comment: { user: { type: 'User' } }
		});
		expect(mocks.scheduleCommentEmail).toHaveBeenCalledTimes(1);
	});
});
