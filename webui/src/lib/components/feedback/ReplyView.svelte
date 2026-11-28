<script lang="ts">
	/** One thing the contributor wrote back (a `ContributorReply`), shown as text. */
	import type { ContributorReply } from '$lib/types/feedback';
	import { linkRuns } from '$lib/utils/linkRuns';

	interface Props {
		reply: ContributorReply;
		/** Says what it answered, for replies listed away from their item. */
		note?: string;
	}

	let { reply, note }: Props = $props();

	function when(iso: string): string {
		return new Date(iso).toLocaleString(undefined, {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

<article class="rounded-md border border-border bg-background p-2.5 text-sm text-foreground">
	<header class="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
		<span class="font-medium text-foreground">You</span>
		<span>· {when(reply.createdAt)}</span>
		{#if note}<span>· {note}</span>{/if}
		<a
			href={reply.url}
			target="_blank"
			rel="noopener noreferrer"
			class="ml-auto text-primary hover:underline">View on GitHub ↗</a
		>
	</header>
	<p class="break-words whitespace-pre-wrap">
		{#each linkRuns(reply.body) as run}{#if run.href}<a
					href={run.href}
					target="_blank"
					rel="noopener noreferrer"
					class="text-primary underline">{run.text}</a
				>{:else}{run.text}{/if}{/each}
	</p>
</article>
