/**
 * The contributor writing back to the reviewer from `/submissions/[pr]`, without a GitHub
 * account: an answer to a feedback item, or a question of their own.
 *
 * The reply is posted on the PR, by the bot on a bot PR (or with the author's own token on a
 * fork PR), under a marker that feedback.ts reads back as a `ContributorReply`. An answer to
 * an inline comment goes into that comment's review thread; anything else is a conversation
 * comment that names what it answers. Slurs and profanity are masked (moderation.ts), and the
 * text can't ping anyone or forge the editor's markers.
 */
import { env as privateEnv } from '$env/dynamic/private';
import { createIssueComment, replyToReviewComment } from '$lib/server/github';
import { REPLY_HEADING, replyMarker } from '$lib/server/feedback';
import { censorText } from '$lib/server/moderation';
import type { FeedbackItem } from '$lib/types/feedback';

export const MAX_REPLY_LENGTH = 4000;

/** Stop a contributor's text from pinging people. */
export function quiet(text: string): string {
	return text.replace(/@(?=[A-Za-z0-9-])/g, '@​');
}

/** Remove HTML comment delimiters, so the text can't carry or hide an editor marker. */
function stripCommentDelimiters(text: string): string {
	let out = text;
	let prev: string;
	do {
		prev = out;
		out = out.replace(/<!--|-->/g, '');
	} while (out !== prev);
	return out;
}

/**
 * Text ready to post, or null when there is nothing to send. `censored` is true when words
 * were masked. Callers check `MAX_REPLY_LENGTH` first, to tell the contributor; this only caps.
 */
export function sanitizeReply(raw: unknown): { text: string; censored: boolean } | null {
	if (typeof raw !== 'string') return null;
	const text = stripCommentDelimiters(raw.replace(/\r\n?/g, '\n'))
		.trim()
		.slice(0, MAX_REPLY_LENGTH);
	if (text === '') return null;
	return censorText(quiet(text));
}

/** The comment body: marker, heading, what it answers (outside a thread), the text. */
export function formatReply(text: string, replyTo?: FeedbackItem | null): string {
	const lines = [replyMarker(replyTo?.id), `${REPLY_HEADING} (sent from the web editor)`, ''];
	if (replyTo && replyTo.kind !== 'inline') {
		const who = replyTo.source === 'ai' ? 'the automated review' : replyTo.author;
		const excerpt = replyTo.body.replace(/\s+/g, ' ').trim();
		const short = excerpt.length > 160 ? `${excerpt.slice(0, 159)}…` : excerpt;
		// The reviewer's text may hold a lone `<!--`, which would hide everything after it.
		lines.push(
			`> In reply to [${quiet(who)}](${replyTo.url}): ${quiet(stripCommentDelimiters(short))}`,
			''
		);
	}
	lines.push(text);
	return lines.join('\n');
}

/** Post a sanitized reply on the PR. `replyTo` must be an item of the PR's current feedback. */
export async function postReply(opts: {
	token: string;
	prNumber: number;
	text: string;
	replyTo?: FeedbackItem | null;
}): Promise<void> {
	const owner = privateEnv.GITHUB_UPSTREAM_OWNER;
	const repo = privateEnv.GITHUB_UPSTREAM_REPO;
	if (!owner || !repo)
		throw new Error('GITHUB_UPSTREAM_OWNER / GITHUB_UPSTREAM_REPO are not configured');
	const body = formatReply(opts.text, opts.replyTo);
	// GitHub takes thread replies only on a thread's first comment, so an answer to a follow-up
	// goes to its thread root; the marker still names the item it answers.
	const replyTo = opts.replyTo;
	const inline =
		replyTo?.kind === 'inline' ? Number((replyTo.thread ?? replyTo.id).slice(1)) : null;
	if (inline !== null && Number.isInteger(inline)) {
		await replyToReviewComment(opts.token, owner, repo, opts.prNumber, inline, body);
	} else {
		await createIssueComment(opts.token, owner, repo, opts.prNumber, body);
	}
}
