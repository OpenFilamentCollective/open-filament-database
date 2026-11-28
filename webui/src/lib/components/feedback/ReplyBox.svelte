<script lang="ts">
	/**
	 * Write back to the reviewer: an answer to one feedback item (`replyTo`) or a general
	 * question. Posted on the PR by POST /api/submissions/[pr]/reply (contributorReplies.ts).
	 */
	import { Button, LoadingSpinner } from '$lib/components/ui';

	interface Props {
		prNumber: number;
		/** The feedback item answered, or absent for a general reply. */
		replyTo?: string;
		placeholder?: string;
		/** Called once the reply is posted; `censored` when words were masked. */
		onSent?: (result: { censored: boolean }) => void | Promise<void>;
		onCancel?: () => void;
		autofocus?: boolean;
	}

	let { prNumber, replyTo, placeholder, onSent, onCancel, autofocus = false }: Props = $props();

	/** Matches MAX_REPLY_LENGTH in contributorReplies.ts. */
	const MAX = 4000;

	let text = $state('');
	let sending = $state(false);
	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let length = $derived(text.trim().length);

	async function send() {
		if (length === 0 || length > MAX || sending) return;
		sending = true;
		error = null;
		notice = null;
		try {
			const res = await fetch(`/api/submissions/${prNumber}/reply`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text, replyTo })
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				error = body.error || 'Could not send your reply.';
				return;
			}
			text = '';
			notice = body.censored
				? 'Sent. Some words were masked before it was posted.'
				: 'Sent. The reviewer will see it on the contribution.';
			await onSent?.({ censored: !!body.censored });
		} catch {
			error = 'Could not reach the server.';
		} finally {
			sending = false;
		}
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void send();
		}
	}
</script>

<div class="space-y-2">
	<!-- svelte-ignore a11y_autofocus -->
	<textarea
		bind:value={text}
		{onkeydown}
		{autofocus}
		rows="3"
		maxlength={MAX + 200}
		placeholder={placeholder ?? 'Write your reply…'}
		aria-label={replyTo ? 'Your reply' : 'Your message to the reviewer'}
		class="w-full rounded-md border bg-background p-2.5 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
	></textarea>
	<div class="flex flex-wrap items-center gap-3">
		<Button
			onclick={send}
			variant="primary"
			size="sm"
			disabled={sending || length === 0 || length > MAX}
		>
			{#if sending}
				<LoadingSpinner /> Sending…
			{:else}
				Send
			{/if}
		</Button>
		{#if onCancel}
			<Button onclick={onCancel} variant="ghost" size="sm">Cancel</Button>
		{/if}
		<span class="text-xs {length > MAX ? 'text-destructive' : 'text-muted-foreground'}">
			{length > MAX * 0.8 ? `${length} / ${MAX}` : ''}
		</span>
		<span class="ml-auto text-xs text-muted-foreground">
			Posted publicly on the contribution's GitHub page.
		</span>
	</div>
	{#if error}
		<p class="text-sm text-destructive">{error}</p>
	{:else if notice}
		<p class="text-sm text-muted-foreground">{notice}</p>
	{/if}
</div>
