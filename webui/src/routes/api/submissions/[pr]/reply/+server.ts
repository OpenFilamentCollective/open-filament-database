/**
 * The contributor writes back to the reviewer (see contributorReplies.ts).
 *
 * Body: `{ text, replyTo? }`, where `replyTo` is the id of a feedback item on the PR
 * (`c123`, `r123`, `t123`) or absent for a general reply or question. Only the submitter, while
 * the submission is open or returned (`replyAccess`). Returns `{ ok, censored }`; `censored`
 * says some words were masked before posting.
 */
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { takeRateLimits } from '$lib/server/rateLimit';
import { previewFor } from '$lib/server/devFixtures';
import { getPrFeedback, invalidateFeedback } from '$lib/server/feedback';
import { getInstallationToken } from '$lib/server/githubApp';
import { getGitHubToken } from '$lib/server/auth';
import { MAX_REPLY_LENGTH, postReply, sanitizeReply } from '$lib/server/contributorReplies';
import {
	ContextError,
	loadSubmissionContext,
	parsePrNumber,
	replyAccess
} from '$lib/server/submissionContext';

/** Replies per PR, and per visitor, each hour. */
const PER_PR_PER_HOUR = 10;
const PER_IP_PER_HOUR = 20;

function tooMany(retryAfterMs: number | undefined) {
	return json(
		{ error: 'You have sent a lot of replies. Please wait a while before sending another.' },
		{
			status: 429,
			headers: { 'Retry-After': String(Math.ceil((retryAfterMs || 3_600_000) / 1000)) }
		}
	);
}

export const POST: RequestHandler = async ({ params, request, cookies, getClientAddress }) => {
	let prNumber: number;
	try {
		prNumber = parsePrNumber(params.pr);
	} catch (err) {
		return json({ error: (err as Error).message }, { status: 404 });
	}
	if (previewFor(cookies, prNumber)) {
		return json({ error: 'Replies are off in a development preview.' }, { status: 403 });
	}

	let body: any;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}
	if (typeof body?.text === 'string' && body.text.trim().length > MAX_REPLY_LENGTH) {
		return json(
			{ error: `Replies can be at most ${MAX_REPLY_LENGTH} characters.` },
			{ status: 400 }
		);
	}
	const reply = sanitizeReply(body?.text);
	if (!reply) return json({ error: 'Write something to send.' }, { status: 400 });
	if (body.replyTo !== undefined && body.replyTo !== null && typeof body.replyTo !== 'string') {
		return json({ error: 'replyTo must be a feedback item id' }, { status: 400 });
	}

	try {
		const ctx = await loadSubmissionContext(prNumber, cookies);
		const access = replyAccess(ctx);
		if (!access.allowed) {
			return json({ error: access.reason, reply: access }, { status: access.signIn ? 401 : 403 });
		}

		let replyTo = null;
		if (body.replyTo) {
			const feedback = await getPrFeedback(prNumber, ctx.token);
			replyTo = feedback?.items.find((item) => item.id === body.replyTo) ?? null;
			if (!replyTo) {
				return json(
					{ error: 'That comment is no longer open. Reload the page and try again.' },
					{ status: 409 }
				);
			}
		}

		// Both limits are checked before either is used, and given back when nothing is posted.
		const slot = takeRateLimits([
			{ key: `reply-ip:${getClientAddress()}`, limit: PER_IP_PER_HOUR },
			{ key: `reply-pr:${prNumber}`, limit: PER_PR_PER_HOUR }
		]);
		if (!slot.allowed) return tooMany(slot.retryAfterMs);

		try {
			// The bot posts on a bot PR; a fork PR's author posts as themselves.
			const token =
				ctx.access.kind === 'bot' ? await getInstallationToken() : getGitHubToken(cookies);
			if (!token) {
				slot.refund();
				return json({ error: 'GitHub sign-in expired. Please sign in again.' }, { status: 401 });
			}
			await postReply({ token, prNumber, text: reply.text, replyTo });
		} catch (err) {
			slot.refund();
			throw err;
		}
		invalidateFeedback(prNumber);
		return json({ ok: true, censored: reply.censored });
	} catch (err) {
		if (err instanceof ContextError) return json({ error: err.message }, { status: err.status });
		console.error(`[Reply] Could not post a reply on #${prNumber}:`, err);
		return json({ error: 'Could not send your reply. Please try again.' }, { status: 502 });
	}
};
