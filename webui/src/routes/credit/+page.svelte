<script lang="ts">
	import { env } from '$env/dynamic/public';

	// Badge files are built from docs/badges and published by the dataset build at
	// {API}/credit/. Snippets always use the canonical URLs; previews and downloads use
	// the configured API so a local build can be checked before it's deployed.
	const CANONICAL_API = 'https://api.openfilamentdatabase.org';
	const HOME = 'https://openfilamentdatabase.org';
	const REPO = 'https://github.com/OpenFilamentCollective/open-filament-database';
	const CDN =
		'https://cdn.jsdelivr.net/gh/OpenFilamentCollective/open-filament-database@main/docs/badges';
	const ALT = 'Filament data from Open Filament Database';
	const KIT = `${CANONICAL_API}/credit`;

	// Sizes of the generated SVGs (docs/badges/generate.py).
	const FOOTER_SIZE = { w: 221, h: 44 };
	const FLAT_SIZE = { w: 243, h: 20 };

	const assetBase = `${(env.PUBLIC_API_BASE_URL || CANONICAL_API).replace(/\/$/, '')}/credit`;

	const textHtml = `Filament data from <a href="${HOME}">Open Filament Database</a>`;
	const textMd = `Filament data from [Open Filament Database](${HOME})`;

	const badgeHtml = (theme: 'light' | 'dark') =>
		`<a href="${HOME}"><img src="${KIT}/ofd-badge-${theme}.svg" alt="${ALT}" width="${FOOTER_SIZE.w}" height="${FOOTER_SIZE.h}"></a>`;
	const pictureHtml = [
		`<a href="${HOME}">`,
		`  <picture>`,
		`    <source media="(prefers-color-scheme: dark)" srcset="${KIT}/ofd-badge-dark.svg">`,
		`    <img src="${KIT}/ofd-badge-light.svg" alt="${ALT}" width="${FOOTER_SIZE.w}" height="${FOOTER_SIZE.h}">`,
		`  </picture>`,
		`</a>`
	].join('\n');
	const flatMd = `[![${ALT}](${KIT}/ofd-badge-flat.svg)](${HOME})`;
	const flatHtml = `<a href="${HOME}"><img src="${KIT}/ofd-badge-flat.svg" alt="${ALT}" width="${FLAT_SIZE.w}" height="${FLAT_SIZE.h}"></a>`;
	const iframeHtml = `<iframe src="${KIT}/embed.html?theme=auto" width="${FOOTER_SIZE.w}" height="${FOOTER_SIZE.h}" style="border:0" title="${ALT}" loading="lazy"></iframe>`;

	const badges = [
		{ name: 'ofd-badge-light', label: 'Light', dark: false, snippet: badgeHtml('light') },
		{ name: 'ofd-badge-dark', label: 'Dark', dark: true, snippet: badgeHtml('dark') }
	];

	let copied: string | null = $state(null);

	async function copy(id: string, text: string) {
		try {
			await navigator.clipboard.writeText(text);
			copied = id;
			setTimeout(() => {
				if (copied === id) copied = null;
			}, 1500);
		} catch {
			// Clipboard unavailable (insecure context); the text is still selectable.
		}
	}

	// Cross-origin links ignore the `download` attribute, so fetch the file and save it.
	async function download(file: string) {
		const url = `${assetBase}/${file}`;
		try {
			const res = await fetch(url);
			if (!res.ok) throw new Error(String(res.status));
			const blobUrl = URL.createObjectURL(await res.blob());
			const a = document.createElement('a');
			a.href = blobUrl;
			a.download = file;
			a.click();
			URL.revokeObjectURL(blobUrl);
		} catch {
			window.open(url, '_blank', 'noopener');
		}
	}
</script>

<svelte:head>
	<title>Credit the Open Filament Database</title>
	<meta
		name="description"
		content="Badges, text snippets and downloads for crediting the Open Filament Database."
	/>
</svelte:head>

{#snippet snippet(id: string, label: string, code: string)}
	<div class="mb-4">
		<div class="mb-1 flex items-center justify-between">
			<span class="text-xs font-medium text-muted-foreground">{label}</span>
			<button
				type="button"
				onclick={() => copy(id, code)}
				class="rounded-md border bg-background px-2.5 py-0.5 text-xs font-medium transition-colors hover:bg-accent"
			>
				{copied === id ? 'Copied' : 'Copy'}
			</button>
		</div>
		<pre
			class="overflow-x-auto rounded-md border bg-secondary/50 p-3 text-xs break-all whitespace-pre-wrap"><code
				>{code}</code
			></pre>
	</div>
{/snippet}

{#snippet downloads(name: string)}
	<div class="mb-4 flex flex-wrap gap-2">
		{#each [[`${name}.svg`, 'SVG'], [`${name}.png`, 'PNG'], [`${name}@2x.png`, 'PNG @2x']] as [file, label], i (file)}
			<button
				type="button"
				onclick={() => download(file)}
				class={i === 0
					? 'rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90'
					: 'rounded-md border bg-card px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent'}
			>
				Download {label}
			</button>
		{/each}
	</div>
{/snippet}

<div class="container mx-auto max-w-4xl px-6 py-10">
	<header class="mb-10">
		<h1 class="mb-2 text-3xl font-bold tracking-tight">Credit the Open Filament Database</h1>
		<p class="text-lg text-muted-foreground">
			Using the data? Please credit it where it's used, or in your website's footer. It's how other
			people find the database and help it grow.
		</p>
		<div class="mt-4 flex flex-wrap gap-3">
			<!-- eslint-disable svelte/no-navigation-without-resolve -- file download from the API host -->
			<a
				href="{assetBase}/ofd-credit-kit.zip"
				class="inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
			>
				Download everything (.zip)
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			<a
				href="{REPO}/blob/main/ATTRIBUTION.md"
				target="_blank"
				rel="noopener noreferrer"
				class="inline-flex items-center rounded-md border bg-card px-4 py-2 text-sm font-medium transition-colors hover:bg-accent"
			>
				Attribution guide
			</a>
			<a
				href="{REPO}#-used-by"
				target="_blank"
				rel="noopener noreferrer"
				class="inline-flex items-center rounded-md border bg-card px-4 py-2 text-sm font-medium transition-colors hover:bg-accent"
			>
				Projects using OFD
			</a>
		</div>
	</header>

	<section class="mb-8 rounded-lg border bg-card p-6 shadow-sm">
		<h2 class="mb-3 text-xl font-semibold">The short version</h2>
		<p class="mb-2 text-muted-foreground">
			Put a line like this wherever the data shows up, or in your footer:
		</p>
		<p class="mb-5 text-lg font-semibold">
			Filament data from <a href={HOME} class="text-primary hover:underline"
				>Open Filament Database</a
			>
		</p>
		{@render snippet('text-html', 'HTML', textHtml)}
		{@render snippet('text-md', 'Markdown', textMd)}
		<p class="text-sm text-muted-foreground">
			Even better: invite your users to add missing filaments at
			<a href={HOME} class="text-primary hover:underline">openfilamentdatabase.org</a>.
		</p>
	</section>

	<section class="mb-8 rounded-lg border bg-card p-6 shadow-sm">
		<h2 class="mb-4 text-xl font-semibold">Footer badge</h2>
		{#each badges as badge (badge.name)}
			<div
				class="mb-3 flex items-center rounded-md p-5 {badge.dark
					? 'bg-zinc-900'
					: 'border bg-zinc-50'}"
			>
				<img
					src="{assetBase}/{badge.name}.svg"
					alt={ALT}
					width={FOOTER_SIZE.w}
					height={FOOTER_SIZE.h}
				/>
			</div>
			{@render downloads(badge.name)}
			{@render snippet(badge.name, `HTML, ${badge.label.toLowerCase()}`, badge.snippet)}
		{/each}
		{@render snippet('picture', "HTML, follows the visitor's light/dark setting", pictureHtml)}
	</section>

	<section class="mb-8 rounded-lg border bg-card p-6 shadow-sm">
		<h2 class="mb-4 text-xl font-semibold">README badge</h2>
		<div class="mb-3 flex items-center rounded-md border bg-zinc-50 p-5">
			<img
				src="{assetBase}/ofd-badge-flat.svg"
				alt={ALT}
				width={FLAT_SIZE.w}
				height={FLAT_SIZE.h}
			/>
		</div>
		{@render downloads('ofd-badge-flat')}
		{@render snippet('flat-md', 'Markdown', flatMd)}
		{@render snippet('flat-html', 'HTML', flatHtml)}
	</section>

	<section class="mb-8 rounded-lg border bg-card p-6 shadow-sm">
		<h2 class="mb-3 text-xl font-semibold">iframe embed</h2>
		<p class="mb-4 text-sm text-muted-foreground">
			A drop-in embed that follows the visitor's light/dark setting. Use
			<code class="rounded bg-secondary px-1.5 py-0.5 text-xs">?theme=light</code> or
			<code class="rounded bg-secondary px-1.5 py-0.5 text-xs">?theme=dark</code> to fix it. Where you
			can, prefer the image badge above: it's a real link, which search engines and screen readers handle
			better.
		</p>
		{@render snippet('iframe', 'HTML', iframeHtml)}
	</section>

	<section class="mb-8 rounded-lg border bg-card p-6 shadow-sm">
		<h2 class="mb-3 text-xl font-semibold">Other hosting options</h2>
		<p class="mb-4 text-sm text-muted-foreground">
			The badge URLs above are served from {CANONICAL_API.replace('https://', '')}. The same files
			are on jsDelivr and GitHub, or you can download them and host them yourself.
		</p>
		{@render snippet('cdn', 'jsDelivr CDN', `${CDN}/ofd-badge-light.svg`)}
		{@render snippet('github', 'GitHub', `${REPO}/raw/main/docs/badges/ofd-badge-light.svg`)}
	</section>
</div>
