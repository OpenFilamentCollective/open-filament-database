/**
 * Split plain text into plain and URL runs, so URLs can be shown as links without `{@html}`.
 * Used for review feedback and contributor replies, which are shown as text.
 */
export function linkRuns(text: string): { text: string; href?: string }[] {
	const out: { text: string; href?: string }[] = [];
	const re = /https?:\/\/[^\s<>()[\]"']+[^\s<>()[\]"'.,;:!?]/g;
	let last = 0;
	for (const match of text.matchAll(re)) {
		if (match.index! > last) out.push({ text: text.slice(last, match.index) });
		out.push({ text: match[0], href: match[0] });
		last = match.index! + match[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out;
}
