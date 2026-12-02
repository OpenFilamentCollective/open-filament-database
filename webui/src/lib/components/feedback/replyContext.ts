/**
 * Lets feedback items on the /submissions/[pr] page show the contributor's replies and a Reply
 * button (FeedbackItemView), wherever they are rendered there, including inside ChangeCards.
 * Elsewhere (the editor's banners) there is no context, and items show no reply UI.
 */
import { getContext, setContext } from 'svelte';
import type { ContributorReply } from '$lib/types/feedback';

export interface ReplyContext {
	readonly prNumber: number;
	/** Every reply on the PR; read through a getter so it stays reactive. */
	readonly replies: ContributorReply[];
	/** The visitor may send replies. */
	readonly allowed: boolean;
	/** Reload the replies after one was sent. */
	refresh: () => Promise<void>;
}

const KEY = Symbol('ofd-reply-context');

export function setReplyContext(ctx: ReplyContext): void {
	setContext(KEY, ctx);
}

export function getReplyContext(): ReplyContext | undefined {
	return getContext<ReplyContext | undefined>(KEY);
}
