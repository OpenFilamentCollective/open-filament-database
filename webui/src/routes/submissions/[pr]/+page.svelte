<script lang="ts">
	/**
	 * A submission's review feedback, for its contributor. Linked from the "returned" email,
	 * the sticky PR comment and the Changes menu. "Fix in the editor" loads the PR's changes
	 * (stores/revision.ts); they are then editable right here, one card per entry with the
	 * feedback pinned to its fields.
	 *
	 * The contributor can also write back: reply to any item, or ask the reviewer something in
	 * "Questions & replies" (#reply, linked from the emails). Replies are posted on the PR by the
	 * bot, so no GitHub account is needed.
	 */
	import { onMount } from 'svelte';
	import { Button, LoadingSpinner } from '$lib/components/ui';
	import FeedbackItemView from '$lib/components/feedback/FeedbackItemView.svelte';
	import ChangeCard from '$lib/components/feedback/ChangeCard.svelte';
	import FixFlow from '$lib/components/feedback/FixFlow.svelte';
	import ReplyBox from '$lib/components/feedback/ReplyBox.svelte';
	import ReplyView from '$lib/components/feedback/ReplyView.svelte';
	import { setReplyContext } from '$lib/components/feedback/replyContext';
	import { requestSubmit } from '$lib/stores/submitRequest';
	import { authStore } from '$lib/stores/auth';
	import { changeCount, changeStore, changesList } from '$lib/stores/changes';
	import {
		revisionStore,
		generalFeedback,
		isAddressed,
		pendingData,
		openConflicts
	} from '$lib/stores/revision';
	import type { FeedbackItem, SubmissionFeedbackResponse } from '$lib/types/feedback';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let info = $state<SubmissionFeedbackResponse | null>(null);
	let loadError = $state<string | null>(null);
	let loading = $state(true);
	let opening = $state(false);
	let openError = $state<string | null>(null);
	let confirmDiscard = $state(false);

	/** Set when a refresh after a reply failed, so a sent reply that isn't shown is explained. */
	let refreshFailed = $state(false);

	/** `quiet`: refresh in place (after a reply) instead of showing the loading state. */
	async function fetchInfo({ quiet = false }: { quiet?: boolean } = {}) {
		if (!quiet) loading = true;
		loadError = null;
		let failed: string | null = null;
		try {
			const res = await fetch(`/api/submissions/${data.prNumber}`);
			const body = await res.json().catch(() => ({}));
			if (!res.ok) failed = body.error || `Failed to load #${data.prNumber}`;
			else info = body as SubmissionFeedbackResponse;
		} catch {
			failed = 'Could not reach the server.';
		} finally {
			loading = false;
		}
		if (quiet) refreshFailed = failed !== null;
		else {
			loadError = failed;
			if (!failed) refreshFailed = false;
		}
	}

	setReplyContext({
		get prNumber() {
			return data.prNumber;
		},
		get replies() {
			return info?.replies ?? [];
		},
		get allowed() {
			return !!info?.reply?.allowed;
		},
		refresh: () => fetchInfo({ quiet: true })
	});

	/** After a general reply: its "masked" notice stays in the box itself. */
	async function onGeneralReply() {
		await fetchInfo({ quiet: true });
	}

	onMount(async () => {
		await fetchInfo();
		// Something to fix and allowed to fix it: go straight to editing. Only stop here when
		// loading would replace unsaved work (the confirm below) or there is nothing to do.
		if (
			info &&
			info.access.allowed &&
			(info.status === 'returned' || info.status === 'feedback') &&
			!alreadyLoaded &&
			!otherPending
		) {
			await openInEditor({ scroll: false });
		}
	});

	/** Items grouped by the entity they are about; general ones first. */
	let groups = $derived.by(() => {
		const out = new Map<string, FeedbackItem[]>();
		for (const item of info?.items ?? []) {
			const key = item.location?.entityPath ?? '';
			if (!out.has(key)) out.set(key, []);
			out.get(key)!.push(item);
		}
		return [...out.entries()].sort(([a], [b]) =>
			a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)
		);
	});

	let alreadyLoaded = $derived($revisionStore?.prNumber === data.prNumber);
	let otherPending = $derived(!alreadyLoaded && $changeCount > 0);

	const STATUS_TEXT: Record<SubmissionFeedbackResponse['status'], string> = {
		open: 'Awaiting review',
		feedback: 'Feedback to address',
		returned: 'Returned for changes',
		rejected: 'Not accepted',
		merged: 'Merged',
		closed: 'Closed'
	};

	/** How far through the feedback the contributor is, once the PR is loaded. */
	let progress = $derived.by(() => {
		void $changeStore; // isAddressed reads the pending data; re-run when it changes
		const revision = $revisionStore;
		if (!revision || revision.prNumber !== data.prNumber) return null;
		const addressed = revision.feedback.filter((item) =>
			isAddressed(
				revision,
				item,
				item.location?.entityPath ? pendingData(item.location.entityPath) : null
			)
		).length;
		return { total: revision.feedback.length, addressed };
	});

	let general = $derived(alreadyLoaded ? generalFeedback($revisionStore) : []);

	/**
	 * Replies not shown under an item: general ones, and answers to items no longer open
	 * (resolved on GitHub since).
	 */
	let looseReplies = $derived.by(() => {
		const shown = new Set([
			...(info?.items ?? []).map((i) => i.id),
			...(alreadyLoaded ? ($revisionStore?.feedback ?? []).map((i) => i.id) : [])
		]);
		return (info?.replies ?? []).filter((r) => !r.inReplyTo || !shown.has(r.inReplyTo));
	});
	let showConversation = $derived(
		!!info && (info.reply.allowed || !!info.reply.signIn || looseReplies.length > 0)
	);

	/**
	 * Feedback about entries that are no longer part of the changes (undone, or reverted to
	 * the live value): their cards are gone, so they are listed on their own.
	 */
	let orphaned = $derived.by(() => {
		if (!alreadyLoaded || !$revisionStore) return [];
		const paths = new Set(cards.map((c) => c.entity.path));
		return $revisionStore.feedback.filter(
			(i) => i.location?.entityPath && !paths.has(i.location.entityPath)
		);
	});

	/** Fields someone else changed on main since the submission, still undecided. */
	let conflicts = $derived.by(() => {
		void $changeStore; // re-run when the pending data changes
		return alreadyLoaded ? openConflicts($revisionStore) : [];
	});
	let allDone = $derived(
		!!progress && progress.addressed === progress.total && conflicts.length === 0
	);
	let handledEarlier = $derived(
		alreadyLoaded ? ($revisionStore?.handledEarlier ?? []).length : 0
	);

	function when(iso: string): string {
		return new Date(iso).toLocaleString(undefined, {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	function showConflict() {
		document.querySelector('[data-conflict]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	}

	/** The loaded entries, parents first. */
	let cards = $derived(
		alreadyLoaded
			? [...$changesList].sort(
					(a, b) =>
						a.entity.path.split('/').length - b.entity.path.split('/').length ||
						a.entity.path.localeCompare(b.entity.path)
				)
			: []
	);

	async function openInEditor({ scroll = true }: { scroll?: boolean } = {}) {
		if (otherPending && !confirmDiscard) {
			confirmDiscard = true;
			return;
		}
		opening = true;
		openError = null;
		const result = await revisionStore.load(data.prNumber);
		opening = false;
		confirmDiscard = false;
		if (!result.ok) {
			openError = result.error;
			return;
		}
		// Stay: the changes are editable on this page now.
		if (scroll) {
			document
				.getElementById('your-changes')
				?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}

	function signIn(kind: 'github' | 'simplyprint') {
		const here = `/submissions/${data.prNumber}`;
		if (kind === 'github') authStore.ghLogin(here);
		else authStore.spLogin(here);
	}

	function entityTitle(path: string): string {
		const parts = path.split('/');
		const name = parts.at(-1)?.replace(/_/g, ' ') ?? path;
		const type =
			parts.length === 2
				? parts[0] === 'stores'
					? 'Store'
					: 'Brand'
				: parts.at(-2)?.replace(/s$/, '');
		return `${type ? type.charAt(0).toUpperCase() + type.slice(1) : ''} ${name}`.trim();
	}
</script>

{#snippet editorButton(label: string, variant: 'primary' | 'outline')}
	{#if confirmDiscard}
		<div
			class="mb-3 rounded-md border border-warning-border bg-warning-surface p-3 text-sm text-warning-foreground"
		>
			This replaces the {$changeCount} unsaved change{$changeCount === 1 ? '' : 's'} you have in the
			editor.
		</div>
	{/if}
	<div class="flex flex-wrap items-center gap-3">
		<Button
			onclick={() => openInEditor()}
			variant={confirmDiscard ? 'destructive' : variant}
			size="md"
			disabled={opening}
		>
			{#if opening}
				<LoadingSpinner /> Loading…
			{:else if confirmDiscard}
				Replace them and continue
			{:else}
				{label}
			{/if}
		</Button>
		{#if confirmDiscard}
			<Button onclick={() => (confirmDiscard = false)} variant="ghost" size="md">Cancel</Button>
		{/if}
	</div>
	{#if openError}
		<p class="mt-3 text-sm text-destructive">{openError}</p>
	{/if}
{/snippet}

<svelte:head>
	<title>Your contribution · Open Filament Database</title>
</svelte:head>

<div class="container mx-auto max-w-3xl px-4 py-8">
	{#if loading}
		<div class="flex items-center gap-2 text-muted-foreground">
			<LoadingSpinner /> Loading your contribution…
		</div>
	{:else if loadError}
		<div class="rounded-md bg-destructive/10 p-4 text-sm text-destructive">{loadError}</div>
	{:else if info}
		<header class="mb-6">
			<div class="flex items-start justify-between gap-4">
				<h1 class="mb-3 text-2xl font-bold">{info.pr.title}</h1>
				<a
					href={info.pr.url}
					target="_blank"
					rel="noopener noreferrer"
					title="See this contribution on GitHub"
					aria-label="See this contribution on GitHub"
					class="mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						class="h-4 w-4"
						viewBox="0 0 16 16"
						fill="currentColor"
						aria-hidden="true"
					>
						<path
							d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
						/>
					</svg>
					GitHub
				</a>
			</div>
			<span
				class="inline-block rounded-full px-3 py-1 text-xs font-medium {info.status === 'merged'
					? 'bg-green-500/15 text-green-700 dark:text-green-400'
					: info.status === 'feedback' || info.status === 'returned'
						? 'bg-warning-surface text-warning-foreground'
						: info.status === 'rejected' || info.status === 'closed'
							? 'bg-muted text-muted-foreground'
							: 'bg-primary/10 text-primary'}"
			>
				{STATUS_TEXT[info.status]}
			</span>
		</header>

		{#if info.outcome?.supersededBy}
			<p class="mb-8 rounded-lg border p-4 text-sm">
				You sent a fixed version:
				<a href="/submissions/{info.outcome.supersededBy}" class="text-primary hover:underline"
					>see it here</a
				>.
			</p>
		{:else if info.status === 'merged'}
			<p class="mb-8 rounded-lg border p-4 text-sm">
				Accepted. It goes live with the next nightly update. Thank you!
			</p>
		{:else if info.status === 'rejected'}
			<div class="mb-8 rounded-lg border p-4 text-sm">
				<p>A reviewer decided not to add this contribution.</p>
				{#if info.outcome?.reason}
					<blockquote class="mt-2 border-l-2 pl-3 text-muted-foreground">
						{info.outcome.reason}
					</blockquote>
				{/if}
			</div>
		{:else if info.status === 'closed'}
			<p class="mb-8 rounded-lg border p-4 text-sm">
				This contribution was closed without being added.
			</p>
		{:else if info.status === 'open' && info.revisedAt && !alreadyLoaded}
			<section class="mb-8 rounded-lg border bg-card p-5 text-sm shadow-sm">
				<p>
					You sent your fixes on <strong>{when(info.revisedAt)}</strong>. The reviewer will look
					again; anything new they ask for will show up here.
				</p>
				{#if info.access.allowed}
					<div class="mt-4">{@render editorButton('Make more changes', 'outline')}</div>
				{/if}
			</section>
		{:else if info.status === 'open' && !alreadyLoaded}
			<p class="mb-8 rounded-lg border p-4 text-sm">
				Waiting for a reviewer. There is no feedback yet.
			</p>
		{:else}
			<!-- Returned, or open with feedback: what happened and what to do. -->
			<section class="mb-8 rounded-lg border bg-card p-5 shadow-sm">
				{#if info.items.length === 0}
					<h2 class="mb-2 text-lg font-semibold">Make your changes</h2>
					<p class="mb-3 text-sm">
						There is no open feedback. Change what you need below, then press Send fixes.
					</p>
				{:else}
					<h2 class="mb-2 text-lg font-semibold">A few things need fixing</h2>
					<p class="mb-3 text-sm">
						A reviewer found {info.items.length === 1 ? 'something' : 'some things'} to change in your contribution.
						{alreadyLoaded
							? 'Each one is shown next to the field it is about.'
							: 'Open it in the editor to fix them.'}
					</p>
				{/if}
				<ul class="mb-5 space-y-1 text-sm text-muted-foreground">
					<li><strong class="text-foreground">Change the field</strong> to fix it.</li>
					<li>
						<strong class="text-foreground">Mark done</strong> if it is already right, or fixed somewhere
						else.
					</li>
					<li>
						<strong class="text-foreground">💬 Comment</strong> to tell the reviewer why a value is like
						it is.
					</li>
					{#if info.reply.allowed}
						<li>
							<strong class="text-foreground">Reply</strong> to answer the reviewer or ask about something,
							without changing anything.
						</li>
					{/if}
					<li>
						When you're done, press <strong class="text-foreground">Send fixes</strong>.
					</li>
				</ul>

				{#if handledEarlier > 0}
					<p class="mb-4 text-sm text-muted-foreground">
						{handledEarlier} item{handledEarlier === 1 ? ' you' : 's you'} dealt with before
						{handledEarlier === 1 ? 'is' : 'are'} already marked done. Mark
						{handledEarlier === 1 ? 'it' : 'any'} not done if it still needs work.
					</p>
				{/if}

				{#if conflicts.length > 0}
					<div
						class="mb-4 rounded-md border border-warning-border bg-warning-surface p-3 text-sm text-warning-foreground"
					>
						<p>
							<strong
								>Someone else changed {conflicts.length === 1
									? 'a field'
									: `${conflicts.length} fields`} you also changed</strong
							>
							on the live database after you submitted. Sending your version would replace their
							change, so check each one marked ⚠: use the live value, or keep yours.
						</p>
						<button
							type="button"
							class="mt-2 cursor-pointer text-xs font-medium text-primary hover:underline"
							onclick={showConflict}
						>
							Show me
						</button>
					</div>
				{/if}

				<FixFlow current={allDone ? 'send' : 'fix'} />

				<div class="mt-5 border-t pt-4">
					{#if alreadyLoaded && progress}
						<div class="flex flex-wrap items-center justify-between gap-3">
							<p class="text-sm">
								<strong>{progress.addressed} of {progress.total}</strong> fixed.
								{#if conflicts.length > 0}
									<span class="text-warning-foreground"
										>{conflicts.length} change{conflicts.length === 1 ? '' : 's'} by someone else to
										check.</span
									>
								{:else if allDone}
									<span class="font-medium text-green-700 dark:text-green-300">All done.</span>
								{/if}
							</p>
							<Button onclick={requestSubmit} variant={allDone ? 'primary' : 'outline'} size="md">
								Send fixes
							</Button>
						</div>
					{:else if info.access.allowed}
						{@render editorButton('Fix in the editor', 'primary')}
					{:else if info.access.signIn}
						<p class="mb-3 text-sm text-muted-foreground">{info.access.reason}</p>
						<Button onclick={() => signIn(info!.access.signIn!)} variant="primary" size="md">
							Sign in with {info.access.signIn === 'github' ? 'GitHub' : 'SimplyPrint'}
						</Button>
						{#if info.access.signIn === 'simplyprint'}
							<button
								onclick={() => signIn('github')}
								class="ml-3 cursor-pointer text-xs text-muted-foreground hover:underline"
							>
								Maintainer? Sign in with GitHub
							</button>
						{/if}
					{:else if info.access.reason}
						<p class="text-sm text-muted-foreground">{info.access.reason}</p>
					{/if}
				</div>
			</section>
		{/if}

		{#if alreadyLoaded}
			{#if general.length > 0}
				<h2 class="mb-3 text-lg font-semibold">General feedback</h2>
				<ul class="mb-8 space-y-2">
					{#each general as item (item.id)}
						<li>
							<FeedbackItemView
								{item}
								markedDone={($revisionStore?.done ?? []).includes(item.id)}
				earlier={($revisionStore?.handledEarlier ?? []).includes(item.id)}
								onToggleDone={() =>
									revisionStore.setDone(item.id, !($revisionStore?.done ?? []).includes(item.id))}
							/>
						</li>
					{/each}
				</ul>
			{/if}
			{#if orphaned.length > 0}
				<h2 class="mb-1 text-lg font-semibold">About entries you no longer change</h2>
				<p class="mb-3 text-sm text-muted-foreground">
					These entries now match the live database, so this feedback may not apply any more.
				</p>
				<ul class="mb-8 space-y-2">
					{#each orphaned as item (item.id)}
						<li>
							<FeedbackItemView
								{item}
								showEntity
								markedDone={($revisionStore?.done ?? []).includes(item.id)}
								earlier={($revisionStore?.handledEarlier ?? []).includes(item.id)}
								onToggleDone={() =>
									revisionStore.setDone(item.id, !($revisionStore?.done ?? []).includes(item.id))}
							/>
						</li>
					{/each}
				</ul>
			{/if}
			<h2 id="your-changes" class="mb-1 scroll-mt-4 text-lg font-semibold">Your changes</h2>
			{#if cards.length === 0}
				<p class="mb-4 rounded-lg border p-4 text-sm">
					Nothing left to send: everything you changed now matches the live database. If that is
					what you want, there is nothing to resubmit; press <strong>Stop fixing</strong> at the top.
				</p>
			{:else}
				<p class="mb-4 text-sm text-muted-foreground">
					Your edits are kept in the editor until you submit them.
				</p>
			{/if}
			<div class="space-y-4">
				{#each cards as change (change.entity.path)}
					<ChangeCard {change} />
				{/each}
			</div>
		{:else if info.items.length > 0}
			<h2 class="mb-3 text-lg font-semibold">
				{info.status === 'open' && info.revisedAt ? 'Earlier feedback' : 'Feedback'}
			</h2>
			<div class="space-y-6">
				{#each groups as [entityPath, items] (entityPath)}
					<section>
						<h3 class="mb-2 text-sm font-semibold text-muted-foreground">
							{#if entityPath}
								{entityTitle(entityPath)}
							{:else}
								General
							{/if}
						</h3>
						<ul class="space-y-2">
							{#each items as item (item.id)}
								<li><FeedbackItemView {item} /></li>
							{/each}
						</ul>
					</section>
				{/each}
			</div>
			{#if info.truncated}
				<p class="mt-4 text-xs text-muted-foreground">
					There is a lot of discussion on this contribution; only the latest 100 comments of each
					kind are shown.
				</p>
			{/if}
		{/if}

		{#if showConversation}
			<section id="reply" class="mt-10 scroll-mt-4 border-t pt-6">
				<h2 class="mb-1 text-lg font-semibold">Questions & replies</h2>
				<p class="mb-4 text-sm text-muted-foreground">
					Ask the reviewer something, or answer a question they asked. Your message is posted on
					this contribution for the reviewers. When they answer, it shows up here and you get an
					email.
				</p>
				{#if looseReplies.length > 0}
					<ul class="mb-4 space-y-2">
						{#each looseReplies as reply (reply.id)}
							<li>
								<ReplyView
									{reply}
									note={reply.inReplyTo ? 'about an earlier comment' : undefined}
								/>
							</li>
						{/each}
					</ul>
				{/if}
				{#if info.reply.allowed}
					<ReplyBox
						prNumber={data.prNumber}
						placeholder="Ask a question or leave a comment for the reviewer…"
						onSent={onGeneralReply}
					/>
				{:else if info.reply.signIn}
					<p class="mb-3 text-sm text-muted-foreground">{info.reply.reason}</p>
					<Button onclick={() => signIn(info!.reply.signIn!)} variant="outline" size="md">
						Sign in with {info.reply.signIn === 'github' ? 'GitHub' : 'SimplyPrint'}
					</Button>
				{:else if info.reply.reason}
					<p class="text-sm text-muted-foreground">{info.reply.reason}</p>
				{/if}
			</section>
		{/if}
	{/if}
</div>

{#if refreshFailed}
	<div
		role="status"
		class="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-lg items-center gap-3 rounded-md border border-warning-border bg-warning-surface p-3 text-sm text-warning-foreground shadow-lg"
	>
		<span class="flex-1"
			>Your reply was sent, but this page couldn't refresh to show it. Reload to see it; there's no
			need to send it again.</span
		>
		<button
			type="button"
			class="cursor-pointer font-medium underline"
			onclick={() => fetchInfo({ quiet: true })}>Retry</button
		>
	</div>
{/if}
