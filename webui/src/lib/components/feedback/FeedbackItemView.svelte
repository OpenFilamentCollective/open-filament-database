<script lang="ts">
	/**
	 * One review feedback item (see src/lib/server/feedback.ts): who said it, where, and what.
	 * Bodies are plain text from GitHub; they are shown as text, with line breaks kept and
	 * bare URLs linked, never rendered as HTML.
	 *
	 * On the /submissions/[pr] page (a reply context, replyContext.ts) it also shows the
	 * contributor's replies to the item and lets them reply.
	 *
	 * A suggestion already committed to the PR (`item.applied`) is shown for information: no
	 * warning colours and nothing to mark done. Its badge says who made it, when that is known.
	 */
	import { authorLabel, type FeedbackItem } from '$lib/types/feedback';
	import { linkRuns as runs } from '$lib/utils/linkRuns';
	import { getReplyContext } from './replyContext';
	import ReplyBox from './ReplyBox.svelte';
	import ReplyView from './ReplyView.svelte';

	interface Props {
		item: FeedbackItem;
		/** The contributor changed the field this item is about since loading the PR. */
		changed?: boolean;
		/** Show which entity the item is about (the /submissions page; banners already know). */
		showEntity?: boolean;
		/** The contributor marked it as dealt with. */
		markedDone?: boolean;
		/** Marked done because it was dealt with in an earlier round (an earlier fix or load). */
		earlier?: boolean;
		/** When set, a "Mark done" toggle is shown. */
		onToggleDone?: () => void;
		/** Pinned under its field, inside the field's box: no label, no box of its own. */
		compact?: boolean;
	}

	let {
		item,
		changed = false,
		showEntity = false,
		markedDone = false,
		earlier = false,
		onToggleDone,
		compact = false
	}: Props = $props();

	let addressed = $derived(changed || markedDone);
	/** Nothing left to do here: dealt with, or a change already made. */
	let quiet = $derived(addressed || !!item.applied);
	/** The applied badge's tooltip, by who committed the change. */
	const APPLIED_TITLE = {
		reviewer: 'A reviewer committed this change to your submission. It is already in your changes.',
		contributor: 'You already made this change. It is in your changes.',
		unknown: 'This change is already in your submission.'
	} as const;
	/** An addressed item folds to one line unless the contributor opens it again. */
	let expanded = $state(false);
	let collapsed = $derived(addressed && !expanded);

	const replyCtx = getReplyContext();
	let replies = $derived(replyCtx ? replyCtx.replies.filter((r) => r.inReplyTo === item.id) : []);
	let replying = $state(false);
	let masked = $state(false);

	let who = $derived(item.source === 'ai' ? 'Automated review' : authorLabel(item));
	let entityName = $derived(item.location?.entityPath?.split('/').at(-1)?.replace(/_/g, ' '));
</script>

<article
	class="text-sm {compact ? 'border-t border-warning-border p-2.5' : 'rounded-md border p-3'} {quiet
		? 'border-border bg-background/60 opacity-75'
		: 'border-warning-border bg-warning-surface text-warning-foreground'}"
>
	<header
		class="{collapsed
			? ''
			: 'mb-1.5'} flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
	>
		<span class="font-medium {quiet ? 'text-foreground' : 'text-warning-foreground'}">{who}</span>
		{#if item.source === 'ai'}
			<span class="rounded bg-muted px-1.5 py-0.5">unverified</span>
		{/if}
		{#if showEntity && entityName}
			<span>on <span class="font-medium text-foreground">{entityName}</span></span>
		{/if}
		{#if compact}
			<!-- Pinned under its field: the label would repeat it. -->
		{:else if item.location?.label}
			<span
				>· <code class="rounded bg-muted px-1 py-0.5 font-mono">{item.location.label}</code></span
			>
		{:else if item.location && !item.location.entityPath}
			<span
				>· <code class="rounded bg-muted px-1 py-0.5 font-mono">{item.location.repoPath}</code
				></span
			>
		{/if}
		{#if item.applied}
			<span
				class="rounded bg-green-500/15 px-1.5 py-0.5 text-green-700 dark:text-green-300"
				title={APPLIED_TITLE[item.applied]}
				>{item.applied === 'reviewer' ? '✓ applied by reviewer' : '✓ applied'}</span
			>
		{:else if item.outdated}
			<span title="The line this was written about has changed since.">· outdated</span>
		{/if}
		{#if item.applied}
			<!-- Nothing to do: the badge above says it is done. -->
		{:else if changed}
			<span class="rounded bg-green-500/15 px-1.5 py-0.5 text-green-700 dark:text-green-300"
				>✓ fixed</span
			>
		{:else if markedDone && earlier}
			<span
				class="rounded bg-green-500/15 px-1.5 py-0.5 text-green-700 dark:text-green-300"
				title="You dealt with this in an earlier update. Mark it not done if it still needs work."
				>✓ dealt with before</span
			>
		{:else if markedDone}
			<span class="rounded bg-green-500/15 px-1.5 py-0.5 text-green-700 dark:text-green-300"
				>✓ marked done</span
			>
		{/if}
		{#if onToggleDone && !changed && !item.applied}
			<button
				type="button"
				class="cursor-pointer text-primary hover:underline"
				onclick={onToggleDone}
			>
				{markedDone ? 'Not done' : 'Mark done'}
			</button>
		{/if}
		{#if replyCtx?.allowed && !collapsed && !replying}
			<button
				type="button"
				class="cursor-pointer text-primary hover:underline"
				onclick={() => (replying = true)}
			>
				Reply
			</button>
		{/if}
		{#if addressed}
			<button
				type="button"
				class="cursor-pointer text-muted-foreground hover:text-foreground hover:underline"
				aria-expanded={expanded}
				onclick={() => (expanded = !expanded)}
			>
				{expanded ? 'Hide issues' : 'Show issues'}
			</button>
		{/if}
		<a
			href={item.url}
			target="_blank"
			rel="noopener noreferrer"
			class="ml-auto text-primary hover:underline"
		>
			View on GitHub ↗
		</a>
	</header>
	{#if !collapsed && item.context}
		<blockquote class="mb-1.5 border-l-2 pl-2 text-xs text-muted-foreground">
			In reply to {item.context.author === 'github-actions'
				? 'the automated review'
				: item.context.author}: {item.context.excerpt}
		</blockquote>
	{/if}
	{#if !collapsed}
		<p class="break-words whitespace-pre-wrap">
			{#each runs(item.body) as run}{#if run.href}<a
						href={run.href}
						target="_blank"
						rel="noopener noreferrer"
						class="text-primary underline">{run.text}</a
					>{:else}{run.text}{/if}{/each}
		</p>
	{/if}
	{#if !collapsed && replies.length > 0}
		<ul class="mt-2 space-y-1.5">
			{#each replies as reply (reply.id)}
				<li><ReplyView {reply} /></li>
			{/each}
		</ul>
	{/if}
	{#if masked && !replying}
		<p class="mt-1.5 text-xs text-muted-foreground">
			Some words in your reply were masked before it was posted.
		</p>
	{/if}
	{#if replyCtx && replying && !collapsed}
		<div class="mt-2">
			<ReplyBox
				prNumber={replyCtx.prNumber}
				replyTo={item.id}
				autofocus
				placeholder="Answer this, or ask the reviewer about it…"
				onSent={async ({ censored }) => {
					replying = false;
					masked = censored;
					await replyCtx.refresh();
				}}
				onCancel={() => (replying = false)}
			/>
		</div>
	{/if}
</article>
