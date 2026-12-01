/**
 * Review feedback on a pull request, collected for the contributor.
 *
 * Maintainers write feedback the way they always have, as comments on GitHub. This module
 * decides which of those comments a contributor should be shown, maps inline comments to
 * the entity and field they are about, and is the single source for every surface that
 * shows feedback: the `/submissions/[pr]` page, the editor's feedback banners, the
 * "returned" email and the sticky PR comment.
 *
 * The rules (agreed with the maintainers; see docs/webui.md "Review feedback"):
 * - Every human comment counts: conversation comments, review bodies, inline comments.
 * - Of the bots, only the inline findings of the *latest* AI review count. Earlier AI runs
 *   repeat themselves, and the summary comment is a dashboard, not feedback.
 * - A comment that starts with "note" (any case, e.g. "Note to self:") never counts. That is
 *   how maintainers write to each other on a PR.
 * - Nothing in a resolved thread counts. Resolving a thread is how a single item is dismissed.
 *   The exception is a suggestion already committed to the PR ("applied"): it stays, resolved
 *   or not, so the contributor sees what was changed. It is information, not a to-do. Who
 *   committed it (a reviewer, the contributor, or no telling) comes from the PR's commits.
 * - A "reject" comment is the reason for a rejection, not feedback (see `rejectComment`).
 * - The PR author's own comments, slash commands and dismissed reviews never count.
 *
 * What the contributor writes back (contributorReplies.ts) is collected separately as
 * `replies`: the bot's marked reply comments on bot PRs, the author's own comments on fork PRs.
 */
import {
	parseTree,
	findNodeAtOffset,
	findNodeAtLocation,
	getNodePath,
	type Node as JsonNode
} from 'jsonc-parser';
import { env as privateEnv } from '$env/dynamic/private';
import { authorLabel } from '$lib/types/feedback';
import { githubGraphQL, getFileTextAtRef } from '$lib/server/github';
import { repoPathToEntityPath } from '$lib/server/prBuilder';

// --- Types (shared with the browser; see $lib/types/feedback.ts) ---

import type {
	PrKind,
	AppliedBy,
	FeedbackLocation,
	FeedbackItem,
	RejectComment,
	PrSummary,
	PrFeedback,
	ContributorReply
} from '$lib/types/feedback';
export type {
	PrKind,
	AppliedBy,
	FeedbackLocation,
	FeedbackItem,
	RejectComment,
	PrSummary,
	PrFeedback,
	ContributorReply
};

// --- Rules ---

/** Login of the Actions bot that posts the AI review, as GraphQL spells it (no `[bot]`). */
export const AI_REVIEW_LOGIN = 'github-actions';

/**
 * Mark the comment the editor posts when a fix is pushed onto a PR (revision.ts). A
 * contributor's push records when fixes were last sent; a maintainer's push gets its own
 * marker so it never counts as the contributor dealing with the feedback. Neither is feedback.
 */
export const REVISION_MARKER = '<!-- ofd-revision -->';
export const MAINTAINER_REVISION_MARKER = '<!-- ofd-revision:maintainer -->';

/** The notice's exact shape, so a marker pasted into a real comment doesn't hide it. */
const REVISION_NOTICE =
	/^(<!-- ofd-revision(:maintainer)? -->\n)?Updated via the web editor by (.+) \(([0-9a-f]{7})\)\.$/;

/**
 * The editor's push notice: who pushed (`contributor`/`maintainer`) and the commit's short
 * SHA. Null for any other comment.
 */
function revisionNotice(body: string): { by: 'contributor' | 'maintainer'; sha: string } | null {
	const match = REVISION_NOTICE.exec(body.trim());
	if (!match) return null;
	const sha = match[4];
	if (match[2]) return { by: 'maintainer', sha };
	if (match[1]) return { by: 'contributor', sha };
	// From before the markers existed: only the wording tells them apart.
	return { by: match[3] === 'the contributor' ? 'contributor' : 'maintainer', sha };
}

/**
 * Mark a contributor's reply posted by the bot (contributorReplies.ts), naming the item it
 * answers when there is one: `<!-- ofd-reply -->` or `<!-- ofd-reply:c123 -->`. Only trusted
 * when the PR's own author (the bot, on a bot PR) posted it.
 */
export function replyMarker(inReplyTo?: string | null): string {
	return inReplyTo ? `<!-- ofd-reply:${inReplyTo} -->` : '<!-- ofd-reply -->';
}

const REPLY_MARKER = /^<!-- ofd-reply(?::([a-z]\d+))? -->\n?/;

/** The reply marker at the start of `body`: `{ inReplyTo }`, or null when there is none. */
export function parseReplyMarker(body: string): { inReplyTo: string | null } | null {
	const match = REPLY_MARKER.exec(body.trimStart());
	return match ? { inReplyTo: match[1] ?? null } : null;
}

/** The heading the bot puts above a contributor's reply; dropped when showing it to them. */
export const REPLY_HEADING = '💬 **Reply from the contributor**';

/** A reply's text for the contributor: no marker, heading or quoted context. */
function replyBody(body: string): string {
	const lines = cleanBody(body).split('\n');
	if (lines[0]?.startsWith(REPLY_HEADING)) lines.shift();
	while (lines.length && lines[0].trim() === '') lines.shift();
	if (lines[0]?.startsWith('> In reply to ')) lines.shift();
	return lines.join('\n').trim();
}

const NOTE = /^[\s>*_~`#-]*notes?\b/i;
const REJECT = /^[\s>*_~`#-]*reject(?:ed|ing)?\b[\s:.,-]*/i;
const COMMAND = /^\s*\//;

export function isNote(body: string): boolean {
	return NOTE.test(body);
}

/** The rejection reason when `body` is a "Reject…" comment, else null. */
export function rejectReason(body: string): string | null {
	const match = REJECT.exec(body);
	if (!match) return null;
	return body.slice(match[0].length).trim();
}

/**
 * Which submission path opened a PR, from its branch name: the bot pushes `ofd-anon-<uuid>`
 * to upstream, the signed-in flow pushes `ofd-changes-<timestamp>` to the user's fork.
 * Both carry the submission UUID marker in the body, so the branch is what tells them apart.
 */
export function prKind(headRef: string, headOwner?: string | null): PrKind {
	// The branch name alone can be copied: the bot pushes to upstream, the signed-in flow to
	// the user's fork, so a known head owner must match too. Unknown (a deleted fork, or a
	// caller without it) falls back to the name.
	const upstreamOwner = privateEnv.GITHUB_UPSTREAM_OWNER;
	const known = !!headOwner && !!upstreamOwner;
	const onUpstream = known && headOwner!.toLowerCase() === upstreamOwner!.toLowerCase();
	if (headRef.startsWith('ofd-anon-')) return !known || onUpstream ? 'bot' : 'other';
	if (headRef.startsWith('ofd-changes-')) return !known || !onUpstream ? 'fork' : 'other';
	return 'other';
}

/** True for a PR the web editor opened, the only kind the feedback loop acts on. */
export function isWebEditorPr(kind: PrKind): boolean {
	return kind === 'bot' || kind === 'fork';
}

/** A GitHub suggestion block; group 1 is the text it would put in place of the lines. */
const SUGGESTION = /```suggestion[^\n]*\n([\s\S]*?)```/g;

/** How an applied suggestion is labelled, by who committed it (`AppliedBy`). */
const APPLIED_LABEL: Record<AppliedBy, string> = {
	reviewer: 'Changed by the reviewer',
	contributor: 'You already applied this',
	unknown: 'Already applied'
};

/**
 * Turn a GitHub comment body into text a contributor can read without GitHub's renderer.
 * HTML comments (bot markers) go, images become their URL, and a suggestion block is
 * labelled as the value the reviewer proposes, or, once `applied`, as a change already made
 * (by whom, when known).
 */
export function cleanBody(body: string, { applied }: { applied?: AppliedBy } = {}): string {
	return (
		body
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi, '[image: $1]')
			.replace(SUGGESTION, (_m, inner: string) => {
				const text = inner.replace(/\n$/, '');
				if (!applied)
					return text.trim()
						? `Suggested change:\n${text}`
						: 'Suggested change: remove these lines';
				const label = APPLIED_LABEL[applied];
				return text.trim() ? `${label}:\n${text}` : `${label}: removed these lines`;
			})
			// The AI review tags each finding "_(AI opinion)_" (older runs: "_(unverified: AI
			// opinion)_"). Every surface already says an item is automated, and a returned item
			// has been checked by the maintainer who sent it back, so the tag is just noise.
			.replace(/\s*[_*]\((?:unverified\b[^)]*|AI opinion)\)[_*]/gi, '')
			.replace(/\r\n/g, '\n')
			.replace(/\n{3,}/g, '\n\n')
			.trim()
	);
}

function excerpt(body: string, max = 200): string {
	const text = cleanBody(body).replace(/\s+/g, ' ');
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// --- Applied suggestions ---

/** The text of each suggestion block in a comment, as the lines it would write. */
export function suggestionBlocks(body: string): string[] {
	return [...body.replace(/\r\n/g, '\n').matchAll(SUGGESTION)].map((m) => m[1].replace(/\n$/, ''));
}

/**
 * Lines as compared for "is this suggestion in the file": no whitespace (indentation, or
 * spacing a later restyle changed) and no trailing comma (the line may now be the last one).
 * Blank lines are dropped.
 */
function normalizedLines(text: string): string[] {
	return text
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((line) => line.replace(/\s+/g, '').replace(/,$/, ''))
		.filter(Boolean);
}

/** How many times `block` appears as consecutive lines of `lines`. */
function occurrences(lines: string[], block: string[]): number {
	let count = 0;
	for (let i = 0; i + block.length <= lines.length; i++) {
		if (block.every((line, j) => lines[i + j] === line)) count++;
	}
	return count;
}

/**
 * Whether a comment's suggestion is in the PR's head: every block of it appears in the file at
 * the head more often than in the file the comment was written on (`original`, when known), so
 * a line that was already there elsewhere doesn't count. A suggestion that only removes lines
 * (an empty block) leaves nothing to look for, so it is never seen as applied.
 */
export function suggestionApplied(body: string, head: string, original: string | null): boolean {
	const blocks = suggestionBlocks(body).map(normalizedLines);
	if (blocks.length === 0 || blocks.some((block) => block.length === 0)) return false;
	const headLines = normalizedLines(head);
	const originalLines = original === null ? [] : normalizedLines(original);
	return blocks.every((block) => occurrences(headLines, block) > occurrences(originalLines, block));
}

// --- Raw GraphQL shape (exported for tests) ---

export interface RawAuthor {
	login: string;
	__typename: string;
	/** The profile name ("Frida Rosenaa"); users only, and often unset. */
	name?: string | null;
}

export interface RawComment {
	databaseId: number;
	body: string;
	url: string;
	createdAt: string;
	author: RawAuthor | null;
}

export interface RawThreadComment extends RawComment {
	pullRequestReview: { databaseId: number } | null;
	replyTo: { databaseId: number } | null;
	commit: { oid: string } | null;
	originalCommit: { oid: string } | null;
}

export interface RawReview extends RawComment {
	state: string;
	submittedAt: string | null;
}

export interface RawThread {
	isResolved: boolean;
	isOutdated: boolean;
	path: string;
	line: number | null;
	originalLine: number | null;
	diffSide: 'LEFT' | 'RIGHT';
	comments: { nodes: RawThreadComment[] };
}

/** A commit's author as git recorded it, and the GitHub user that maps to (null for a bot). */
export interface RawGitActor {
	name: string | null;
	email: string | null;
	user: { login: string } | null;
}

export interface RawCommit {
	oid: string;
	committedDate: string;
	author: RawGitActor | null;
}

export interface RawPullRequest {
	number: number;
	title: string;
	url: string;
	state: 'OPEN' | 'CLOSED' | 'MERGED';
	merged: boolean;
	updatedAt: string;
	closedAt: string | null;
	body: string;
	author: RawAuthor | null;
	headRefName: string;
	headRefOid: string;
	headRepository: { name: string; owner: { login: string } } | null;
	maintainerCanModify: boolean;
	comments: { totalCount: number; nodes: RawComment[] };
	reviews: { totalCount: number; nodes: RawReview[] };
	reviewThreads: { totalCount: number; nodes: RawThread[] };
	/** The newest commits on the PR, oldest first: who applied a suggestion (`appliedBy`). */
	commits?: { nodes: { commit: RawCommit }[] };
}

const PAGE = 100;
/**
 * GitHub connections run oldest first, so `last:` keeps the newest items when a PR has more
 * than a page: the closing "Reject…" comment and the latest review are always among them.
 */
const THREAD_PAGE = 50;

const FEEDBACK_QUERY = `
query PrFeedback($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number title url state merged updatedAt closedAt body
      author { login __typename ... on User { name } }
      headRefName headRefOid
      headRepository { name owner { login } }
      maintainerCanModify
      comments(last: ${PAGE}) {
        totalCount
        nodes { databaseId body url createdAt author { login __typename ... on User { name } } }
      }
      reviews(last: ${PAGE}) {
        totalCount
        nodes { databaseId body url createdAt state submittedAt author { login __typename ... on User { name } } }
      }
      reviewThreads(last: ${PAGE}) {
        totalCount
        nodes {
          isResolved isOutdated path line originalLine diffSide
          comments(last: ${THREAD_PAGE}) {
            nodes {
              databaseId body url createdAt
              author { login __typename ... on User { name } }
              pullRequestReview { databaseId }
              replyTo { databaseId }
              commit { oid }
              originalCommit { oid }
            }
          }
        }
      }
      commits(last: ${PAGE}) {
        nodes { commit { oid committedDate author { name email user { login } } } }
      }
    }
  }
}`;

// --- Selection (pure; the rules above live here) ---

function isBot(author: RawAuthor | null): boolean {
	return author?.__typename === 'Bot';
}

function login(author: RawAuthor | null): string {
	return author?.login ?? 'ghost';
}

/** The author's profile name, when they set one that says more than the login. */
function profileName(author: RawAuthor | null): string | undefined {
	const name = author?.name?.trim();
	return name && name !== author?.login ? name : undefined;
}

/** Whether an editor push notice is the submission's own: posted by the bot or the PR's author. */
function trustedNotice(c: RawComment, pr: PrSummary): boolean {
	return isBot(c.author) || login(c.author) === pr.author;
}

export function summarizePr(raw: RawPullRequest): PrSummary {
	return {
		number: raw.number,
		title: raw.title,
		url: raw.url,
		state: raw.state === 'OPEN' ? 'open' : 'closed',
		merged: raw.merged,
		author: login(raw.author),
		authorIsBot: isBot(raw.author),
		headRef: raw.headRefName,
		headSha: raw.headRefOid,
		headOwner: raw.headRepository?.owner.login ?? null,
		headRepo: raw.headRepository?.name ?? null,
		maintainerCanModify: raw.maintainerCanModify,
		kind: prKind(raw.headRefName, raw.headRepository?.owner.login),
		updatedAt: raw.updatedAt,
		closedAt: raw.closedAt
	};
}

// --- Who applied a suggestion ---

/** Whether a git author is the GitHub App `appLogin` (GraphQL spells its login without `[bot]`). */
function isApp(actor: RawGitActor | null, appLogin: string): boolean {
	const bot = `${appLogin}[bot]`.toLowerCase();
	const user = actor?.user?.login.toLowerCase();
	return (
		user === bot ||
		user === appLogin.toLowerCase() ||
		actor?.name?.toLowerCase() === bot ||
		!!actor?.email?.toLowerCase().includes(`+${bot}@`)
	);
}

/**
 * Who made a commit on the PR. The contributor's commits are:
 * - on a bot PR, the bot's: the web editor pushes for them through the GitHub App (anonBot.ts,
 *   revision.ts), and the commit carries the app's `<slug>[bot]` identity with no user. A
 *   maintainer's push through the editor is the bot's too, but its notice names the commit
 *   (`maintainerPushes`, short SHAs), so it counts as a reviewer's;
 * - on any other PR, those whose author is the PR's author.
 * Anyone else is a reviewer. A fork commit whose author GitHub can't link to a user is unknown.
 */
function commitBy(commit: RawCommit, pr: PrSummary, maintainerPushes: string[]): AppliedBy {
	if (pr.kind === 'bot' && pr.authorIsBot) {
		if (!isApp(commit.author, pr.author)) return 'reviewer';
		return maintainerPushes.some((sha) => commit.oid.startsWith(sha)) ? 'reviewer' : 'contributor';
	}
	const user = commit.author?.user?.login;
	if (!user) return 'unknown';
	return user.toLowerCase() === pr.author.toLowerCase() ? 'contributor' : 'reviewer';
}

/**
 * Who committed a suggestion written at `since`, from the PR's commits after it: all by others
 * is `reviewer`, all by the contributor `contributor`, anything else (a mix, no commits read,
 * an author GitHub can't name) `unknown`. Pure: it reads only `raw`.
 */
export function appliedBy(raw: RawPullRequest, since: string): AppliedBy {
	if (!raw.author) return 'unknown';
	const pr = summarizePr(raw);
	const maintainerPushes = raw.comments.nodes.flatMap((c) => {
		const notice = revisionNotice(c.body);
		return notice?.by === 'maintainer' && trustedNotice(c, pr) ? [notice.sha] : [];
	});
	const after = Date.parse(since);
	const by = new Set(
		(raw.commits?.nodes ?? [])
			.map((node) => node.commit)
			.filter((commit) => Date.parse(commit.committedDate) > after)
			.map((commit) => commitBy(commit, pr, maintainerPushes))
	);
	return by.size === 1 ? [...by][0] : 'unknown';
}

/**
 * Apply the feedback rules to a PR's comments. Locations carry the file and line but no
 * pointer yet; `getPrFeedback` fills those in from the file contents.
 *
 * `applied` holds the thread comments (by `databaseId`) whose suggestion is committed to the
 * PR (`appliedSuggestions`). Those are shown as changes already made, by whoever `appliedBy`
 * finds, even in a resolved thread.
 */
export function selectFeedback(
	raw: RawPullRequest,
	applied: ReadonlySet<number> = new Set()
): PrFeedback {
	const pr = summarizePr(raw);
	const prAuthor = pr.authorIsBot ? null : pr.author;
	const items: FeedbackItem[] = [];
	const replies: ContributorReply[] = [];
	let rejectComment: RejectComment | null = null;

	/**
	 * A comment the contributor wrote back: on a bot PR, the bot's marked reply; on a fork PR,
	 * the author's own comment (marked when sent from the reply box). Commands and the editor's
	 * push notices are not replies.
	 */
	const asReply = (c: RawComment): { inReplyTo: string | null } | null => {
		if (login(c.author) !== pr.author || c.body.trim() === '') return null;
		const marker = parseReplyMarker(c.body);
		if (marker) return marker;
		if (pr.kind !== 'fork' || pr.authorIsBot || COMMAND.test(c.body)) return null;
		return { inReplyTo: null };
	};

	/** A human comment that may be shown, after the note/command/author rules. */
	const humanEligible = (c: RawComment): boolean =>
		!isBot(c.author) &&
		login(c.author) !== prAuthor &&
		c.body.trim() !== '' &&
		!isNote(c.body) &&
		!COMMAND.test(c.body);

	const considerReject = (c: RawComment) => {
		if (isBot(c.author) || login(c.author) === prAuthor) return false;
		const reason = rejectReason(c.body);
		if (reason === null) return false;
		if (!rejectComment || c.createdAt >= rejectComment.createdAt) {
			rejectComment = { author: login(c.author), reason, createdAt: c.createdAt, url: c.url };
		}
		return true;
	};

	// Conversation comments.
	let revisedAt: string | null = null;
	for (const c of raw.comments.nodes) {
		const notice = revisionNotice(c.body);
		if (notice) {
			// Only the submission's own pushes count: posted by the bot (bot PRs) or the PR's
			// author (fork PRs). Anyone else's copy is ignored, and never shown as feedback.
			if (
				notice.by === 'contributor' &&
				trustedNotice(c, pr) &&
				(!revisedAt || c.createdAt > revisedAt)
			)
				revisedAt = c.createdAt;
			continue;
		}
		const reply = asReply(c);
		if (reply) {
			replies.push({
				id: `c${c.databaseId}`,
				body: replyBody(c.body),
				url: c.url,
				createdAt: c.createdAt,
				inReplyTo: reply.inReplyTo
			});
			continue;
		}
		if (considerReject(c)) continue;
		if (!humanEligible(c)) continue;
		items.push({
			id: `c${c.databaseId}`,
			kind: 'comment',
			source: 'maintainer',
			author: login(c.author),
			authorName: profileName(c.author),
			body: cleanBody(c.body),
			url: c.url,
			createdAt: c.createdAt,
			outdated: false
		});
	}

	// Review bodies. A dismissed review was withdrawn; a pending one isn't submitted yet.
	let latestAiReview: RawReview | null = null;
	for (const r of raw.reviews.nodes) {
		if (r.state === 'PENDING') continue;
		if (isBot(r.author) && login(r.author) === AI_REVIEW_LOGIN) {
			const at = r.submittedAt ?? r.createdAt;
			if (!latestAiReview || at >= (latestAiReview.submittedAt ?? latestAiReview.createdAt)) {
				latestAiReview = r;
			}
			continue;
		}
		if (r.state === 'DISMISSED') continue;
		if (considerReject(r)) continue;
		if (!humanEligible(r)) continue;
		items.push({
			id: `r${r.databaseId}`,
			kind: 'review',
			source: 'maintainer',
			author: login(r.author),
			authorName: profileName(r.author),
			body: cleanBody(r.body),
			url: r.url,
			createdAt: r.submittedAt ?? r.createdAt,
			outdated: false
		});
	}
	const latestAiReviewId = (latestAiReview as RawReview | null)?.databaseId ?? null;

	// Inline threads.
	for (const thread of raw.reviewThreads.nodes) {
		if (thread.isResolved && !thread.comments.nodes.some((c) => applied.has(c.databaseId)))
			continue;
		const byId = new Map(thread.comments.nodes.map((c) => [c.databaseId, c]));
		const root = thread.comments.nodes.find((c) => !c.replyTo) ?? thread.comments.nodes[0];
		const threadId = root ? `t${root.databaseId}` : undefined;
		for (const c of thread.comments.nodes) {
			const isApplied = applied.has(c.databaseId);
			// Of a resolved thread, only the change already made is kept.
			if (thread.isResolved && !isApplied) continue;
			// In a thread, only an answer counts as a reply: a fork author's own inline notes on
			// their changes (revision.ts) start threads of their own.
			const reply = c.replyTo || parseReplyMarker(c.body) ? asReply(c) : null;
			if (reply) {
				replies.push({
					id: `t${c.databaseId}`,
					body: replyBody(c.body),
					url: c.url,
					createdAt: c.createdAt,
					inReplyTo: reply.inReplyTo ?? (c.replyTo ? `t${c.replyTo.databaseId}` : null),
					thread: threadId
				});
				continue;
			}
			const fromLatestAi =
				isBot(c.author) &&
				login(c.author) === AI_REVIEW_LOGIN &&
				latestAiReviewId !== null &&
				c.pullRequestReview?.databaseId === latestAiReviewId;
			if (!fromLatestAi) {
				if (considerReject(c)) continue;
				if (!humanEligible(c)) continue;
			}
			const parent = c.replyTo ? byId.get(c.replyTo.databaseId) : undefined;
			const useOriginal = thread.isOutdated || thread.line === null;
			const by = isApplied ? appliedBy(raw, c.createdAt) : undefined;
			items.push({
				id: `t${c.databaseId}`,
				kind: 'inline',
				source: fromLatestAi ? 'ai' : 'maintainer',
				author: login(c.author),
				authorName: profileName(c.author),
				body: cleanBody(c.body, { applied: by }),
				url: c.url,
				createdAt: c.createdAt,
				outdated: thread.isOutdated,
				...(by && { applied: by }),
				context: parent
					? { author: login(parent.author), excerpt: excerpt(parent.body) }
					: undefined,
				location: {
					repoPath: thread.path,
					line: (useOriginal ? thread.originalLine : thread.line) ?? null,
					entityPath: null,
					entityType: null,
					pointer: null,
					label: null
				},
				thread: threadId
			});
		}
	}

	const truncated =
		raw.comments.totalCount > raw.comments.nodes.length ||
		raw.reviews.totalCount > raw.reviews.nodes.length ||
		raw.reviewThreads.totalCount > raw.reviewThreads.nodes.length;

	items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	replies.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	return { pr, items, rejectComment, truncated, revisedAt, replies };
}

// --- Waiting on the contributor ---

/**
 * Whether `reply` answers `item`: it was written later, and either names the item or is in the
 * item's review thread. A general reply (a question from the reply box, or a fork author's own
 * comment) answers nothing: it doesn't say which feedback it is about.
 */
function answers(
	reply: ContributorReply,
	item: Pick<FeedbackItem, 'id' | 'createdAt' | 'kind' | 'thread'>
): boolean {
	if (reply.createdAt <= item.createdAt) return false;
	if (reply.inReplyTo === item.id) return true;
	return !!item.thread && reply.thread === item.thread;
}

/**
 * The feedback still waiting for the contributor: newer than the last fix they sent, and not
 * answered by a reply since. After that it is back with the reviewer. A suggestion already
 * applied never waits on anyone.
 */
export function awaitingContributor<
	T extends Pick<FeedbackItem, 'id' | 'createdAt' | 'kind' | 'thread' | 'applied'>
>(items: T[], revisedAt: string | null, replies: ContributorReply[] = []): T[] {
	return items.filter(
		(item) =>
			!item.applied &&
			(!revisedAt || item.createdAt > revisedAt) &&
			!replies.some((r) => answers(r, item))
	);
}

// --- Line → JSON pointer ---

function escapePointer(segment: string | number): string {
	return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * The JSON path of whatever starts on `line` (1-based) of a JSON document: the property
 * whose key is on that line, or the array element that starts there. Returns null when
 * the text isn't JSON or the line is out of range. A line holding only closing brackets
 * resolves to the enclosing container.
 */
export function jsonPathAtLine(text: string, line: number): (string | number)[] | null {
	const lines = text.split('\n');
	if (!Number.isInteger(line) || line < 1 || line > lines.length) return null;
	const root = parseTree(text);
	if (!root) return null;

	let offset = 0;
	for (let i = 0; i < line - 1; i++) offset += lines[i].length + 1;
	const content = lines[line - 1];
	const indent = content.length - content.trimStart().length;
	let node: JsonNode | undefined = findNodeAtOffset(root, offset + indent, false);
	if (!node) return [];
	// Landing on a property's key, or between key and value, means the property itself.
	if (node.type === 'property' && node.children?.[0]) node = node.children[0];
	return getNodePath(node);
}

/**
 * The inverse of `jsonPathAtLine`: the 1-based line where the value at `path` starts (its
 * key's line, for a property). Null when the path isn't in the document.
 */
export function lineOfPath(text: string, path: (string | number)[]): number | null {
	const root = parseTree(text);
	if (!root) return null;
	const node = findNodeAtLocation(root, path);
	if (!node) return null;
	const offset = node.parent?.type === 'property' ? node.parent.offset : node.offset;
	return text.slice(0, offset).split('\n').length;
}

export function pointerFromPath(prefix: string, path: (string | number)[]): string {
	return prefix + path.map((s) => `/${escapePointer(s)}`).join('');
}

/** `/sizes/0/purchase_links/1/url` → `sizes › 1 › purchase links › 2 › url` (1-based). */
export function labelFromPointer(pointer: string): string | null {
	if (!pointer) return null;
	return pointer
		.split('/')
		.slice(1)
		.map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
		.map((s) => (/^\d+$/.test(s) ? String(Number(s) + 1) : s.replace(/_/g, ' ')))
		.join(' › ');
}

// --- Fetching ---

function upstream(): { owner: string; repo: string } {
	const owner = privateEnv.GITHUB_UPSTREAM_OWNER;
	const repo = privateEnv.GITHUB_UPSTREAM_REPO;
	if (!owner || !repo)
		throw new Error('GITHUB_UPSTREAM_OWNER / GITHUB_UPSTREAM_REPO are not configured');
	return { owner, repo };
}

/** A file's text at a commit, or null when it can't be read. */
type FileAt = (path: string, ref: string) => Promise<string | null>;

/** Read files from the upstream repo, each (path, commit) once per feedback load. */
function fileReader(token: string): FileAt {
	const { owner, repo } = upstream();
	const files = new Map<string, Promise<string | null>>();
	return (path, ref) => {
		const key = `${ref}:${path}`;
		if (!files.has(key)) {
			files.set(
				key,
				getFileTextAtRef(token, owner, repo, path, ref).catch(() => null)
			);
		}
		return files.get(key)!;
	};
}

/**
 * The thread comments whose suggestion is committed to the PR ("Commit suggestion" on GitHub,
 * or the same change made by hand), by `databaseId`. Only an outdated thread can hold one:
 * committing a suggestion changes the lines it is on. Only comments that would be shown are
 * checked, so each costs at most the file at the head (once per path) and the file it was
 * written on, which `locate` reads for an outdated item anyway. Who applied it is `appliedBy`.
 */
async function appliedSuggestions(raw: RawPullRequest, fileAt: FileAt): Promise<Set<number>> {
	const candidates = new Map<number, { comment: RawThreadComment; path: string }>();
	for (const thread of raw.reviewThreads.nodes) {
		if (!thread.isOutdated || thread.diffSide === 'LEFT') continue;
		for (const comment of thread.comments.nodes) {
			if (suggestionBlocks(comment.body).length > 0)
				candidates.set(comment.databaseId, { comment, path: thread.path });
		}
	}
	const applied = new Set<number>();
	if (candidates.size === 0) return applied;

	// The rules still apply to a change already made: a "Note", an older AI run, or the
	// author's own suggestion is not shown, so it isn't worth reading files for.
	const shown = selectFeedback(raw, new Set(candidates.keys())).items.filter((i) => i.applied);
	await Promise.all(
		shown.map(async (item) => {
			const id = Number(item.id.slice(1));
			const { comment, path } = candidates.get(id)!;
			const head = await fileAt(path, raw.headRefOid);
			if (head === null) return;
			const ref = comment.originalCommit?.oid;
			const original = ref ? await fileAt(path, ref) : null;
			if (suggestionApplied(comment.body, head, original)) applied.add(id);
		})
	);
	return applied;
}

/** Fill in each inline item's entity and pointer from the commented file's contents. */
async function locate(raw: RawPullRequest, feedback: PrFeedback, fileAt: FileAt): Promise<void> {
	// Which commit each inline comment's line refers to.
	const commitFor = new Map<string, { ref: string | null; side: 'LEFT' | 'RIGHT' }>();
	for (const thread of raw.reviewThreads.nodes) {
		const useOriginal = thread.isOutdated || thread.line === null;
		for (const c of thread.comments.nodes) {
			commitFor.set(`t${c.databaseId}`, {
				ref: useOriginal ? (c.originalCommit?.oid ?? null) : (c.commit?.oid ?? raw.headRefOid),
				side: thread.diffSide
			});
		}
	}

	await Promise.all(
		feedback.items.map(async (item) => {
			const loc = item.location;
			if (!loc) return;
			const entity = repoPathToEntityPath(loc.repoPath);
			if (!entity) return;
			loc.entityPath = entity.entityPath;
			loc.entityType = entity.type;
			// A comment on a removed line (LEFT side) points into the old file; the entity is
			// still right, but there is no field to point at in the PR's version.
			const commit = commitFor.get(item.id);
			if (!entity.isEntityJson || !loc.line || !commit?.ref || commit.side === 'LEFT') return;
			const text = await fileAt(loc.repoPath, commit.ref);
			if (text === null) return;
			const path = jsonPathAtLine(text, loc.line);
			if (path === null) return;
			loc.pointer = pointerFromPath(entity.pointerPrefix, path);
			loc.label = labelFromPointer(loc.pointer);
		})
	);
}

const CACHE_TTL_MS = 60_000;
const rawCache = new Map<number, { at: number; raw: RawPullRequest }>();
const cache = new Map<number, { updatedAt: string; value: PrFeedback }>();

/** Drop the cached feedback for a PR, e.g. after a push or a webhook event. */
export function invalidateFeedback(prNumber: number): void {
	rawCache.delete(prNumber);
	cache.delete(prNumber);
}

async function fetchRawPr(prNumber: number, token: string): Promise<RawPullRequest | null> {
	const hit = rawCache.get(prNumber);
	if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.raw;
	const { owner, repo } = upstream();
	const data = await githubGraphQL<{ repository: { pullRequest: RawPullRequest | null } | null }>(
		token,
		FEEDBACK_QUERY,
		{ owner, repo, number: prNumber }
	);
	const raw = data.repository?.pullRequest ?? null;
	if (raw) rawCache.set(prNumber, { at: Date.now(), raw });
	return raw;
}

/** How many feedback items a PR has, without locating them (the maintainer PR list). */
export async function countFeedback(prNumber: number, token: string): Promise<number> {
	const raw = await fetchRawPr(prNumber, token);
	return raw ? selectFeedback(raw).items.length : 0;
}

/**
 * Collect the feedback on a PR. `token` must be able to read the upstream repo; GraphQL
 * has no anonymous access. Returns null when the PR doesn't exist.
 */
export async function getPrFeedback(prNumber: number, token: string): Promise<PrFeedback | null> {
	const raw = await fetchRawPr(prNumber, token);
	if (!raw) return null;

	const hit = cache.get(prNumber);
	if (hit && hit.updatedAt === raw.updatedAt) return hit.value;

	const fileAt = fileReader(token);
	const feedback = selectFeedback(raw, await appliedSuggestions(raw, fileAt));
	if (feedback.truncated) {
		console.warn(
			`[Feedback] PR #${prNumber} has more than ${PAGE} comments, reviews or threads; only the newest are read`
		);
	}
	await locate(raw, feedback, fileAt);
	cache.set(prNumber, { updatedAt: raw.updatedAt, value: feedback });
	return feedback;
}

/** Render feedback as plain text, for emails and the outgoing webhook. */
export function feedbackToText(items: FeedbackItem[]): string {
	return items
		.map((item, i) => {
			const where = item.location
				? `${item.location.entityPath ?? item.location.repoPath}${item.location.label ? ` (${item.location.label})` : ''}`
				: 'General';
			const who = item.source === 'ai' ? 'Automated review' : authorLabel(item);
			return `${i + 1}. ${where}, from ${who}:\n${item.body}`;
		})
		.join('\n\n');
}
