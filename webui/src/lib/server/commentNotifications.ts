/**
 * "A reviewer commented on your submission" emails, so a maintainer's question reaches a
 * contributor who has no GitHub account (they answer from the reply box, contributorReplies.ts).
 *
 * The GitHub webhook calls `scheduleCommentEmail` for every new comment or review on a PR.
 * Comments that arrive close together are batched: the email goes out once the PR has been quiet
 * for OFD_COMMENT_EMAIL_DELAY_MS (default two minutes). It lists only the feedback the
 * contributor still has to deal with and hasn't been emailed about, so notes, bot comments, the
 * unverified AI review and the contributor's own replies never trigger one. The newest comment
 * emailed about is stored per PR (Postgres, with an in-memory cache); the changes-requested
 * email records it too.
 *
 * The timer lives in this process: a restart in the quiet period drops that email, and the
 * comments go out with the next one instead.
 */
import { env as privateEnv } from '$env/dynamic/private';
import { getPool, ensureTablesOnce } from './db';
import { awaitingContributor, getPrFeedback, invalidateFeedback } from '$lib/server/feedback';
import { getEmailByUuidFromDb } from '$lib/server/submissionStore';
import { getReadToken, submissionUrl, webuiUrl } from '$lib/server/readToken';
import { sendNewCommentsEmail } from '$lib/server/email';
import type { FeedbackItem } from '$lib/types/feedback';

const notifiedAt = new Map<number, string>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function delayMs(): number {
	const configured = Number(privateEnv.OFD_COMMENT_EMAIL_DELAY_MS);
	return Number.isFinite(configured) && configured >= 0 ? configured : 120_000;
}

export async function getNotifiedAt(prNumber: number): Promise<string | null> {
	const cached = notifiedAt.get(prNumber);
	if (cached) return cached;
	const pool = getPool();
	if (!pool) return null;
	await ensureTablesOnce();
	const result = await pool.query(
		'SELECT notified_at FROM comment_notifications WHERE pr_number = $1',
		[prNumber]
	);
	const at = result.rows[0]?.notified_at;
	if (!at) return null;
	const iso = at instanceof Date ? at.toISOString() : String(at);
	notifiedAt.set(prNumber, iso);
	return iso;
}

/** Record that the contributor has been emailed about every comment up to `at`. */
export async function markNotified(prNumber: number, at: string): Promise<void> {
	const previous = notifiedAt.get(prNumber);
	if (previous && previous >= at) return;
	notifiedAt.set(prNumber, at);
	const pool = getPool();
	if (!pool) return;
	await ensureTablesOnce();
	await pool.query(
		`INSERT INTO comment_notifications (pr_number, notified_at) VALUES ($1, $2)
		 ON CONFLICT (pr_number) DO UPDATE SET notified_at = GREATEST(comment_notifications.notified_at, $2)`,
		[prNumber, at]
	);
}

/** The newest `createdAt` of `items`, or null for none. */
export function newestAt(items: { createdAt: string }[]): string | null {
	return items.reduce<string | null>(
		(max, i) => (!max || i.createdAt > max ? i.createdAt : max),
		null
	);
}

/** The comments to email about now: open, from a person, and newer than the last email. */
export function itemsToNotify(
	items: FeedbackItem[],
	revisedAt: string | null,
	replies: Parameters<typeof awaitingContributor>[2],
	since: string | null
): FeedbackItem[] {
	return awaitingContributor(items, revisedAt, replies).filter(
		(item) => item.source !== 'ai' && (!since || item.createdAt > since)
	);
}

/** Email the contributor about new comments on an open PR now. Never throws. */
export async function notifyNewComments(
	prNumber: number,
	prUrl: string,
	uuid: string
): Promise<'sent' | 'nothing' | 'no-email'> {
	try {
		const email = await getEmailByUuidFromDb(uuid);
		if (!email) return 'no-email';
		const token = await getReadToken();
		if (!token) return 'nothing';
		invalidateFeedback(prNumber);
		const feedback = await getPrFeedback(prNumber, token);
		// A close has emails of its own (closeOutcome.ts).
		if (!feedback || feedback.pr.state !== 'open') return 'nothing';
		const since = await getNotifiedAt(prNumber);
		const items = itemsToNotify(feedback.items, feedback.revisedAt, feedback.replies, since);
		if (items.length === 0) return 'nothing';
		await sendNewCommentsEmail(
			email,
			prNumber,
			prUrl,
			items,
			webuiUrl() ? submissionUrl(prNumber) : undefined
		);
		await markNotified(prNumber, newestAt(items)!);
		return 'sent';
	} catch (err) {
		console.error(
			`[Comments] Could not email about new comments on #${prNumber}:`,
			(err as Error).message
		);
		return 'nothing';
	}
}

/** Email about new comments once the PR has been quiet for a while (see the module comment). */
export function scheduleCommentEmail(prNumber: number, prUrl: string, uuid: string): void {
	const pending = timers.get(prNumber);
	if (pending) clearTimeout(pending);
	const timer = setTimeout(() => {
		timers.delete(prNumber);
		void notifyNewComments(prNumber, prUrl, uuid);
	}, delayMs());
	timer.unref?.();
	timers.set(prNumber, timer);
}

/** Drop a pending email, e.g. when the changes-requested email already covers it. */
export function cancelCommentEmail(prNumber: number): void {
	const pending = timers.get(prNumber);
	if (pending) clearTimeout(pending);
	timers.delete(prNumber);
}
