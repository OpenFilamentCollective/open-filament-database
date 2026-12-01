/**
 * The feedback rules (feedback.ts), on fixtures modelled on #820 (a fork PR with two AI
 * review runs) and #827 (a bot PR with resolved threads).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/** GitHub for `getPrFeedback`: the PR's GraphQL shape, and files by `<ref>:<path>`. */
const gh = vi.hoisted(() => ({
	raw: null as unknown,
	files: {} as Record<string, string>,
	reads: [] as string[]
}));
vi.mock('$lib/server/github', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/github')>()),
	githubGraphQL: vi.fn(async () => ({ repository: { pullRequest: gh.raw } })),
	getFileTextAtRef: vi.fn(
		async (_t: string, _o: string, _r: string, path: string, ref: string) => {
			gh.reads.push(`${ref}:${path}`);
			return gh.files[`${ref}:${path}`] ?? null;
		}
	)
}));

import {
	getPrFeedback,
	invalidateFeedback,
	suggestionApplied,
	suggestionBlocks,
	appliedBy,
	selectFeedback,
	isNote,
	rejectReason,
	prKind,
	cleanBody,
	jsonPathAtLine,
	lineOfPath,
	pointerFromPath,
	labelFromPointer,
	feedbackToText,
	REVISION_MARKER,
	MAINTAINER_REVISION_MARKER,
	replyMarker,
	parseReplyMarker,
	type RawPullRequest,
	type RawThread,
	type RawThreadComment,
	type RawReview,
	type RawComment,
	type RawCommit
} from '$lib/server/feedback';

const human = (login: string) => ({ login, __typename: 'User' });
const ai = { login: 'github-actions', __typename: 'Bot' };
const otherBot = { login: 'ofd-repo-bot', __typename: 'Bot' };

let nextId = 1;
function comment(
	author: RawComment['author'],
	body: string,
	createdAt = '2026-10-31T10:00:00Z'
): RawComment {
	const id = nextId++;
	return { databaseId: id, body, url: `https://github.com/o/r/pull/1#c${id}`, createdAt, author };
}
function review(
	author: RawReview['author'],
	body: string,
	state: string,
	submittedAt: string
): RawReview {
	return { ...comment(author, body, submittedAt), state, submittedAt };
}
function threadComment(
	author: RawThreadComment['author'],
	body: string,
	reviewId: number | null,
	replyTo: number | null = null,
	createdAt = '2026-10-31T10:00:00Z'
): RawThreadComment {
	return {
		...comment(author, body, createdAt),
		pullRequestReview: reviewId === null ? null : { databaseId: reviewId },
		replyTo: replyTo === null ? null : { databaseId: replyTo },
		commit: { oid: 'head' },
		originalCommit: { oid: 'orig' }
	};
}
function thread(
	path: string,
	line: number,
	comments: RawThreadComment[],
	opts: Partial<RawThread> = {}
): RawThread {
	return {
		isResolved: false,
		isOutdated: false,
		path,
		line,
		originalLine: line,
		diffSide: 'RIGHT',
		comments: { nodes: comments },
		...opts
	};
}
function pr(
	opts: Partial<RawPullRequest> & Pick<RawPullRequest, 'author' | 'headRefName'>
): RawPullRequest {
	const comments = opts.comments ?? { totalCount: 0, nodes: [] };
	const reviews = opts.reviews ?? { totalCount: 0, nodes: [] };
	const reviewThreads = opts.reviewThreads ?? { totalCount: 0, nodes: [] };
	return {
		number: 1,
		title: 'Update Filament Database',
		url: 'https://github.com/o/r/pull/1',
		state: 'OPEN',
		merged: false,
		updatedAt: '2026-11-01T00:00:00Z',
		closedAt: null,
		body: '',
		headRefOid: 'head',
		headRepository: { name: 'r', owner: { login: 'contributor' } },
		maintainerCanModify: true,
		...opts,
		comments,
		reviews,
		reviewThreads
	};
}

let nextSha = 1;
const sha = () => (nextSha++).toString(16).padStart(40, 'a');
/** A commit by a GitHub user. */
function userCommit(user: string, committedDate: string, oid = sha()): RawCommit {
	return {
		oid,
		committedDate,
		author: { name: user, email: `${user}@example.com`, user: { login: user } }
	};
}
/** A commit a GitHub App made through the API: `<slug>[bot]`, no user. */
function appCommit(slug: string, committedDate: string, oid = sha()): RawCommit {
	return {
		oid,
		committedDate,
		author: {
			name: `${slug}[bot]`,
			email: `123456+${slug}[bot]@users.noreply.github.com`,
			user: null
		}
	};
}
const commits = (...nodes: RawCommit[]) => ({ nodes: nodes.map((commit) => ({ commit })) });

const VARIANT = 'data/sunlu/PLA/high_speed_matte_pla/grey/variant.json';
const SIZES = 'data/sunlu/PLA/high_speed_matte_pla/chocolate/sizes.json';

describe('rule helpers', () => {
	it.each([
		['Note to self: figure out why this PR is behind main.', true],
		['note: this is fine', true],
		['NOTE - internal', true],
		['**Note:** bold', true],
		['> Notes for the bot', true],
		['Another more applicable note is that this site does not exist?', false],
		['Notable issue here', false],
		['This is a link to the store listing, not the datasheet.', false]
	])('isNote(%j) is %s', (body, expected) => {
		expect(isNote(body)).toBe(expected);
	});

	it('extracts the rejection reason', () => {
		expect(rejectReason('Rejected: duplicate of #800')).toBe('duplicate of #800');
		expect(rejectReason('reject - not a real product')).toBe('not a real product');
		expect(rejectReason('REJECT')).toBe('');
		expect(rejectReason('Rejecting this one, sorry')).toBe('this one, sorry');
		expect(rejectReason('This should be rejected')).toBeNull();
	});

	it('only trusts a web-editor branch name on the right repository', () => {
		// The bot pushes to upstream (TestOwner in the test env), the signed-in flow to a fork.
		expect(prKind('ofd-anon-x', 'TestOwner')).toBe('bot');
		expect(prKind('ofd-anon-x', 'someone')).toBe('other');
		expect(prKind('ofd-changes-1', 'someone')).toBe('fork');
		expect(prKind('ofd-changes-1', 'testowner')).toBe('other');
		// Unknown owner (a deleted fork): the name decides.
		expect(prKind('ofd-anon-x', null)).toBe('bot');
		expect(prKind('ofd-changes-1', null)).toBe('fork');
	});

	it('tells PR kinds apart by branch', () => {
		expect(prKind('ofd-anon-4df9035c-eff0-4bfc-b4df-4c109ec197cc')).toBe('bot');
		expect(prKind('ofd-changes-1793377165446')).toBe('fork');
		expect(prKind('more_fields')).toBe('other');
	});

	it('cleans bodies for display', () => {
		expect(cleanBody('<!-- marker -->\nHello')).toBe('Hello');
		expect(cleanBody('See <img width="370" alt="image" src="https://x/y.png" />')).toBe(
			'See [image: https://x/y.png]'
		);
		expect(cleanBody('Found it:\n\n```suggestion\n  "name": "Night Sapphire",\n```')).toBe(
			'Found it:\n\nSuggested change:\n  "name": "Night Sapphire",'
		);
		expect(cleanBody('```suggestion\n```')).toBe('Suggested change: remove these lines');
		expect(cleanBody('🟡 Misspelled name. _(unverified: AI opinion)_')).toBe('🟡 Misspelled name.');
		// The current AI review's tag (real #891, #913).
		expect(cleanBody("🔴 The page for this spool (38-7986-2) has no compostability claim. Remove it. _(AI opinion)_")).toBe(
			'🔴 The page for this spool (38-7986-2) has no compostability claim. Remove it.'
		);
		// Only the tag goes, not other parentheses.
		expect(cleanBody('Use the TDS (AI opinion aside, the shop is wrong).')).toBe(
			'Use the TDS (AI opinion aside, the shop is wrong).'
		);
	});

	it('labels an applied suggestion by who made the change', () => {
		const body = 'Found it:\n\n```suggestion\n  "name": "Night Sapphire",\n```';
		expect(cleanBody(body, { applied: 'reviewer' })).toBe(
			'Found it:\n\nChanged by the reviewer:\n  "name": "Night Sapphire",'
		);
		expect(cleanBody(body, { applied: 'contributor' })).toBe(
			'Found it:\n\nYou already applied this:\n  "name": "Night Sapphire",'
		);
		expect(cleanBody(body, { applied: 'unknown' })).toBe(
			'Found it:\n\nAlready applied:\n  "name": "Night Sapphire",'
		);
		expect(cleanBody('```suggestion\n```', { applied: 'contributor' })).toBe(
			'You already applied this: removed these lines'
		);
		expect(cleanBody(body, { applied: undefined })).toBe(cleanBody(body));
	});
});

describe('applied suggestions', () => {
	const j = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
	const suggest = (text: string) => `Typo.\n\n\`\`\`suggestion\n${text}\n\`\`\``;
	const original = j({ id: 'night_saphire', name: 'Night Saphire', color_hex: '#112233' });
	const fixed = j({ id: 'night_saphire', name: 'Night Sapphire', color_hex: '#112233' });

	it('reads the suggestion blocks of a comment', () => {
		expect(suggestionBlocks(suggest('  "name": "Night Sapphire",'))).toEqual([
			'  "name": "Night Sapphire",'
		]);
		expect(suggestionBlocks('```suggestion\r\n  "a": 1\r\n```')).toEqual(['  "a": 1']);
		expect(suggestionBlocks('No suggestion here.')).toEqual([]);
	});

	it('sees a suggestion whose lines are in the head', () => {
		const body = suggest('  "name": "Night Sapphire",');
		expect(suggestionApplied(body, fixed, original)).toBe(true);
		expect(suggestionApplied(body, original, original)).toBe(false);
	});

	it('ignores whitespace and a trailing comma', () => {
		const restyled = '{"id":"night_saphire",\n"color_hex":"#112233",\n\t"name" :  "Night Sapphire"\n}\n';
		expect(suggestionApplied(suggest('    "name": "Night Sapphire",'), restyled, original)).toBe(true);
	});

	it('matches a multi-line suggestion as a block', () => {
		const body = suggest('  "name": "Night Sapphire",\n  "color_hex": "#112233"');
		expect(suggestionApplied(body, fixed, original)).toBe(true);
		const apart = j({ name: 'Night Sapphire', id: 'night_saphire', color_hex: '#112233' });
		expect(suggestionApplied(body, apart, original)).toBe(false);
	});

	it("doesn't count a line that was in the file already", () => {
		const sizes = (second: number) =>
			j([
				{ filament_weight: 1000, diameter: 1.75 },
				{ filament_weight: 500, diameter: second }
			]);
		const body = suggest('    "diameter": 1.75');
		expect(suggestionApplied(body, sizes(2.85), sizes(2.85))).toBe(false);
		expect(suggestionApplied(body, sizes(1.75), sizes(2.85))).toBe(true);
	});

	it('never treats a removal as applied', () => {
		expect(suggestionApplied('```suggestion\n```', original, fixed)).toBe(false);
		expect(suggestionApplied('Just a comment.', fixed, original)).toBe(false);
	});
});

describe('selectFeedback', () => {
	it('fork PR (#820): newest AI run, human replies, minus notes and the author', () => {
		const oldAi = review(
			ai,
			'AI review: see the summary comment.',
			'COMMENTED',
			'2026-10-30T17:00:00Z'
		);
		const newAi = review(
			ai,
			'AI review: see the summary comment.',
			'COMMENTED',
			'2026-10-31T09:00:00Z'
		);
		const maintainerReview = review(human('maintainer'), '', 'COMMENTED', '2026-10-31T08:00:00Z');

		const oldChocolate = threadComment(ai, '🟡 Same ASIN as Black (old run).', oldAi.databaseId);
		const authorReply = threadComment(
			human('contributor'),
			'The correct link is https://amazon.com/dp/X',
			null,
			oldChocolate.databaseId
		);
		const oldGrey = threadComment(ai, '🔵 color_hex changed to a string.', oldAi.databaseId);
		const noteReply = threadComment(
			human('maintainer'),
			"Note: This is totally fine and shouldn't be flagged.",
			maintainerReview.databaseId,
			oldGrey.databaseId
		);
		const oldSunlu = threadComment(ai, '🔵 Sunlu links are generic.', oldAi.databaseId);
		const maintainerReply = threadComment(
			human('maintainer'),
			"Another more applicable note is that this site doesn't seem to exist?",
			maintainerReview.databaseId,
			oldSunlu.databaseId,
			'2026-10-31T08:00:00Z'
		);
		const newChocolate = threadComment(
			ai,
			'🟡 Same ASIN as Black (new run).',
			newAi.databaseId,
			null,
			'2026-10-31T09:00:00Z'
		);

		const result = selectFeedback(
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1793377165446',
				comments: {
					totalCount: 2,
					nodes: [
						comment(
							human('maintainer'),
							'Note to self: figure out why this PR seems to be so far behind main.'
						),
						comment(ai, '<!-- ofd-ai-review -->\n## Automated review\n...')
					]
				},
				reviews: { totalCount: 3, nodes: [oldAi, maintainerReview, newAi] },
				reviewThreads: {
					totalCount: 4,
					nodes: [
						thread(SIZES, 18, [oldChocolate, authorReply]),
						thread(VARIANT, 5, [oldGrey, noteReply]),
						thread('data/sunlu/PLA/high_speed_matte_pla/sakura_pink/sizes.json', 14, [
							oldSunlu,
							maintainerReply
						]),
						thread(SIZES, 18, [newChocolate])
					]
				}
			})
		);

		expect(result.pr.kind).toBe('fork');
		expect(result.rejectComment).toBeNull();
		expect(result.items.map((i) => [i.source, i.body])).toEqual([
			['maintainer', "Another more applicable note is that this site doesn't seem to exist?"],
			['ai', '🟡 Same ASIN as Black (new run).']
		]);
		// A reply carries what it replies to, even when that comment doesn't count itself.
		expect(result.items[0].context).toEqual({
			author: 'github-actions',
			excerpt: '🔵 Sunlu links are generic.'
		});
		expect(result.items[1].location).toMatchObject({ repoPath: SIZES, line: 18 });
	});

	it('bot PR (#827): resolved threads drop out entirely, the bot author is no one', () => {
		const aiReview = review(
			ai,
			'AI review: see the summary comment.',
			'COMMENTED',
			'2026-10-30T23:00:00Z'
		);
		const typo = threadComment(ai, '🟡 The colour name is misspelled.', aiReview.databaseId);
		const drying = threadComment(ai, '🔵 The drying fields are empty.', aiReview.databaseId);
		const dryingReply = threadComment(
			human('maintainer'),
			'This is up to the bot to add, not to complain about.',
			null,
			drying.databaseId
		);
		const datasheet = threadComment(
			human('maintainer'),
			'This is a link to the store listing, not the datasheet.',
			null
		);

		const result = selectFeedback(
			pr({
				author: { login: 'ofd-anon-pr-bot', __typename: 'Bot' },
				headRefName: 'ofd-anon-4df9035c-eff0-4bfc-b4df-4c109ec197cc',
				headRepository: { name: 'test-repo', owner: { login: 'TestOwner' } },
				comments: {
					totalCount: 1,
					nodes: [
						comment(
							human('maintainer'),
							'Note to self: reject this PR once proper "changes system" is in place.'
						)
					]
				},
				reviews: { totalCount: 1, nodes: [aiReview] },
				reviewThreads: {
					totalCount: 3,
					nodes: [
						thread('data/insignia/PLA/glitter_pla/night_saphire/variant.json', 3, [typo]),
						thread('data/insignia/PLA/glitter_pla/filament.json', 1, [drying, dryingReply], {
							isResolved: true
						}),
						thread('data/insignia/PLA/glitter_pla/filament.json', 11, [datasheet])
					]
				}
			})
		);

		expect(result.pr.kind).toBe('bot');
		expect(result.items.map((i) => i.body)).toEqual([
			'🟡 The colour name is misspelled.',
			'This is a link to the store listing, not the datasheet.'
		]);
	});

	it('records when fixes were last sent, and never treats that notice as feedback', () => {
		const result = selectFeedback(
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1',
				comments: {
					totalCount: 4,
					nodes: [
						comment(human('maintainer'), 'Please fix the hex.', '2026-10-31T10:00:00Z'),
						// Posted with the maintainer's own token when they push a fix to a fork PR.
						comment(
							human('maintainer'),
							`${REVISION_MARKER}\nUpdated via the web editor by maintainer (abc1234).`,
							'2026-11-01T10:00:00Z'
						),
						// The same notice from before the marker existed.
						comment(
							human('contributor'),
							'Updated via the web editor by the contributor (def5678).',
							'2026-11-02T10:00:00Z'
						),
						comment(human('maintainer'), 'One more thing.', '2026-11-03T10:00:00Z')
					]
				}
			})
		);
		expect(result.items.map((i) => i.body)).toEqual(['Please fix the hex.', 'One more thing.']);
		expect(result.revisedAt).toBe('2026-11-02T10:00:00Z');
	});

	it("only the submission's own pushes count as fixes sent", () => {
		const notice = (marker: string, who: string) =>
			`${marker}\nUpdated via the web editor by ${who} (abc1234).`;
		const result = selectFeedback(
			pr({
				author: { login: 'ofd-anon-pr-bot', __typename: 'Bot' },
				headRefName: 'ofd-anon-x',
				comments: {
					totalCount: 4,
					nodes: [
						comment(human('maintainer'), 'Please fix the hex.', '2026-10-31T10:00:00Z'),
						// A maintainer's push on a bot PR is posted by the bot too, with its own marker.
						comment(ai, notice(MAINTAINER_REVISION_MARKER, 'maintainer'), '2026-11-01T10:00:00Z'),
						// Someone copying the contributor marker by hand is not the submission.
						comment(human('stranger'), notice(REVISION_MARKER, 'the contributor'), '2026-11-02T10:00:00Z'),
						// A marker inside a real comment doesn't hide the comment.
						comment(human('maintainer'), `${REVISION_MARKER} Also check the TD.`, '2026-11-03T10:00:00Z')
					]
				}
			})
		);
		expect(result.revisedAt).toBeNull();
		expect(result.items.map((i) => i.body)).toEqual(['Please fix the hex.', 'Also check the TD.']);
	});

	it('takes the latest maintainer "Reject" comment as the reason, not as feedback', () => {
		const result = selectFeedback(
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1',
				comments: {
					totalCount: 3,
					nodes: [
						comment(human('maintainer'), 'Reject: older reason', '2026-10-31T10:00:00Z'),
						comment(human('maintainer'), 'Rejected: duplicate of #800', '2026-11-01T10:00:00Z'),
						comment(human('contributor'), 'Reject my own PR please', '2026-11-02T10:00:00Z')
					]
				}
			})
		);
		expect(result.items).toEqual([]);
		expect(result.rejectComment).toMatchObject({
			author: 'maintainer',
			reason: 'duplicate of #800'
		});
	});

	it('skips commands, empty bodies, other bots, dismissed and pending reviews', () => {
		const result = selectFeedback(
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1',
				comments: {
					totalCount: 3,
					nodes: [
						comment(human('maintainer'), '/review'),
						comment(otherBot, 'Brand sign-off: pending'),
						comment(human('maintainer'), 'Please add the GTIN from the spool label.')
					]
				},
				reviews: {
					totalCount: 4,
					nodes: [
						review(human('maintainer'), 'Withdrawn', 'DISMISSED', '2026-10-31T10:00:00Z'),
						review(human('maintainer'), 'Draft', 'PENDING', '2026-10-31T10:00:00Z'),
						review(human('maintainer'), '', 'CHANGES_REQUESTED', '2026-10-31T10:00:00Z'),
						review(
							human('brand-rep'),
							'The density is 1.24, not 1.2.',
							'CHANGES_REQUESTED',
							'2026-10-31T11:00:00Z'
						)
					]
				}
			})
		);
		expect(result.items.map((i) => [i.kind, i.author, i.body])).toEqual([
			['comment', 'maintainer', 'Please add the GTIN from the spool label.'],
			['review', 'brand-rep', 'The density is 1.24, not 1.2.']
		]);
	});

	it('uses the original line for outdated threads and flags truncation', () => {
		const result = selectFeedback(
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1',
				reviewThreads: {
					totalCount: 150,
					nodes: [
						thread(VARIANT, 9, [threadComment(human('maintainer'), 'Wrong hex', null)], {
							isOutdated: true,
							line: null,
							originalLine: 5
						})
					]
				}
			})
		);
		expect(result.items[0]).toMatchObject({ outdated: true, location: { line: 5 } });
		expect(result.truncated).toBe(true);
	});
});

describe('selectFeedback: applied suggestions', () => {
	const suggestion = '```suggestion\n  "name": "Night Sapphire",\n```';

	it('keeps an applied suggestion from a resolved thread, and nothing else of it', () => {
		const applied = threadComment(human('maintainer'), `Typo.\n\n${suggestion}`, 1);
		const reply = threadComment(human('maintainer2'), 'Agreed.', 2, applied.databaseId);
		const open = threadComment(human('maintainer'), `Also here.\n\n${suggestion}`, 3);
		const raw = pr({
			author: human('contributor'),
			headRefName: 'ofd-changes-1',
			commits: commits(userCommit('maintainer', '2026-10-31T11:00:00Z')),
			reviewThreads: {
				totalCount: 2,
				nodes: [
					thread(VARIANT, 3, [applied, reply], { isResolved: true, isOutdated: true }),
					thread(VARIANT, 9, [open])
				]
			}
		});

		const result = selectFeedback(raw, new Set([applied.databaseId]));
		expect(result.items.map((i) => [i.id, i.applied, i.body])).toEqual([
			[
				`t${applied.databaseId}`,
				'reviewer',
				'Typo.\n\nChanged by the reviewer:\n  "name": "Night Sapphire",'
			],
			[`t${open.databaseId}`, undefined, 'Also here.\n\nSuggested change:\n  "name": "Night Sapphire",']
		]);
		// Without it the resolved thread drops out as before.
		expect(selectFeedback(raw).items.map((i) => i.id)).toEqual([`t${open.databaseId}`]);
	});

	it('says who applied it: the contributor, or neutral when that is unclear', () => {
		const applied = threadComment(
			human('maintainer'),
			`Typo.\n\n${suggestion}`,
			1,
			null,
			'2026-10-31T10:00:00Z'
		);
		const raw = (...nodes: RawCommit[]) =>
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1',
				commits: commits(...nodes),
				reviewThreads: {
					totalCount: 1,
					nodes: [thread(VARIANT, 3, [applied], { isOutdated: true })]
				}
			});
		const shown = (r: RawPullRequest) => {
			const [item] = selectFeedback(r, new Set([applied.databaseId])).items;
			return [item.applied, item.body.split('\n')[2]];
		};
		expect(shown(raw(userCommit('contributor', '2026-10-31T12:00:00Z')))).toEqual([
			'contributor',
			'You already applied this:'
		]);
		expect(
			shown(
				raw(
					userCommit('maintainer', '2026-10-31T11:00:00Z'),
					userCommit('contributor', '2026-10-31T12:00:00Z')
				)
			)
		).toEqual(['unknown', 'Already applied:']);
		expect(shown(raw())).toEqual(['unknown', 'Already applied:']);
	});

	it('still applies the rules: a note stays hidden, applied or not', () => {
		const note = threadComment(human('maintainer'), `Note: fixed it.\n\n${suggestion}`, 1);
		const result = selectFeedback(
			pr({
				author: human('contributor'),
				headRefName: 'ofd-changes-1',
				reviewThreads: { totalCount: 1, nodes: [thread(VARIANT, 3, [note], { isResolved: true })] }
			}),
			new Set([note.databaseId])
		);
		expect(result.items).toEqual([]);
	});
});

describe('appliedBy', () => {
	const WRITTEN = '2026-11-01T10:00:00Z';
	const before = '2026-11-01T09:00:00Z';
	/** `hours` after the suggestion was written. */
	const after = (hours: number) => `2026-11-01T${10 + hours}:00:00Z`;

	describe('fork PR: the contributor is the PR author', () => {
		const forkPr = (nodes: RawCommit[]) =>
			pr({
				author: human('Contributor'),
				headRefName: 'ofd-changes-1',
				commits: commits(...nodes)
			});

		it('is the reviewer when everyone who committed since is someone else', () => {
			expect(
				appliedBy(
					forkPr([
						userCommit('contributor', before),
						userCommit('maintainer', after(1)),
						userCommit('maintainer2', after(2))
					]),
					WRITTEN
				)
			).toBe('reviewer');
		});

		it('is the contributor when only they committed since (login in any case)', () => {
			expect(
				appliedBy(
					forkPr([userCommit('maintainer', before), userCommit('contributor', after(1))]),
					WRITTEN
				)
			).toBe('contributor');
		});

		it('is unknown for a mix, no later commits, or an author GitHub cannot name', () => {
			const mix = [userCommit('maintainer', after(1)), userCommit('contributor', after(2))];
			expect(appliedBy(forkPr(mix), WRITTEN)).toBe('unknown');
			expect(appliedBy(forkPr([userCommit('maintainer', before)]), WRITTEN)).toBe('unknown');
			expect(appliedBy(forkPr([]), WRITTEN)).toBe('unknown');
			const unlinked: RawCommit = {
				oid: sha(),
				committedDate: after(1),
				author: { name: 'Someone', email: 'someone@example.com', user: null }
			};
			expect(appliedBy(forkPr([unlinked]), WRITTEN)).toBe('unknown');
			// No commits in the response at all (an older shape).
			expect(
				appliedBy(pr({ author: human('contributor'), headRefName: 'ofd-changes-1' }), WRITTEN)
			).toBe('unknown');
		});
	});

	describe('bot PR: the contributor pushes through the bot', () => {
		const BOT = 'ofd-anon-pr-bot';
		const botPr = (nodes: RawCommit[], conversation: RawComment[] = []) =>
			pr({
				author: { login: BOT, __typename: 'Bot' },
				headRefName: 'ofd-anon-x',
				headRepository: { name: 'r', owner: { login: 'TestOwner' } },
				commits: commits(...nodes),
				comments: { totalCount: conversation.length, nodes: conversation }
			});

		it('is the contributor when only the bot committed since', () => {
			expect(appliedBy(botPr([appCommit(BOT, before), appCommit(BOT, after(1))]), WRITTEN)).toBe(
				'contributor'
			);
			// Known by its name or its noreply address alone.
			const byName: RawCommit = {
				oid: sha(),
				committedDate: after(1),
				author: { name: `${BOT}[bot]`, email: null, user: null }
			};
			const byEmail: RawCommit = {
				oid: sha(),
				committedDate: after(2),
				author: { name: 'x', email: `9+${BOT}[bot]@users.noreply.github.com`, user: null }
			};
			expect(appliedBy(botPr([byName, byEmail]), WRITTEN)).toBe('contributor');
		});

		it('is the reviewer for anyone else, linked to a user or not', () => {
			expect(appliedBy(botPr([userCommit('maintainer', after(1))]), WRITTEN)).toBe('reviewer');
			const unlinked: RawCommit = {
				oid: sha(),
				committedDate: after(1),
				author: { name: 'Maya', email: 'maya@example.com', user: null }
			};
			expect(appliedBy(botPr([unlinked]), WRITTEN)).toBe('reviewer');
			expect(appliedBy(botPr([appCommit('other-app', after(1))]), WRITTEN)).toBe('reviewer');
			expect(
				appliedBy(botPr([appCommit(BOT, after(1)), userCommit('maintainer', after(2))]), WRITTEN)
			).toBe('unknown');
		});

		it("counts a maintainer's push through the editor as the reviewer's", () => {
			const push = appCommit(BOT, after(1), 'abc1234' + 'f'.repeat(33));
			const notice = (marker: string, who: string) =>
				`${marker}\nUpdated via the web editor by ${who} (abc1234).`;
			expect(
				appliedBy(
					botPr(
						[push],
						[comment({ login: BOT, __typename: 'Bot' }, notice(MAINTAINER_REVISION_MARKER, 'maya'))]
					),
					WRITTEN
				)
			).toBe('reviewer');
			// Only the bot's own notice is trusted; a copy pasted by someone else changes nothing.
			expect(
				appliedBy(
					botPr([push], [comment(human('stranger'), notice(MAINTAINER_REVISION_MARKER, 'maya'))]),
					WRITTEN
				)
			).toBe('contributor');
			// A contributor's push notice is the contributor's.
			expect(
				appliedBy(
					botPr(
						[push],
						[comment({ login: BOT, __typename: 'Bot' }, notice(REVISION_MARKER, 'the contributor'))]
					),
					WRITTEN
				)
			).toBe('contributor');
		});
	});
});

describe('getPrFeedback: applied suggestions', () => {
	const j = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
	const NIGHT = 'data/insignia/PLA/glitter_pla/night_saphire/variant.json';

	beforeEach(() => {
		gh.files = {};
		gh.reads = [];
	});

	it('marks a committed suggestion applied, keeps it once resolved, and reads each file once', async () => {
		gh.files[`orig:${NIGHT}`] = j({ id: 'night_saphire', name: 'Night Saphire', color_hex: '#112233' });
		gh.files[`head:${NIGHT}`] = j({ id: 'night_saphire', name: 'Night Sapphire', color_hex: '#112233' });

		const committed = threadComment(
			human('maintainer'),
			'Typo.\n\n```suggestion\n  "name": "Night Sapphire",\n```',
			1,
			null,
			'2026-11-01T10:00:00Z'
		);
		const pending = threadComment(
			human('maintainer'),
			'Wrong hex.\n\n```suggestion\n  "color_hex": "#445566"\n```',
			2,
			null,
			'2026-11-01T11:00:00Z'
		);
		gh.raw = pr({
			number: 4242,
			author: { login: 'ofd-anon-pr-bot', __typename: 'Bot' },
			headRefName: 'ofd-anon-x',
			headRepository: { name: 'test-repo', owner: { login: 'TestOwner' } },
			// "Commit suggestion" by the maintainer, after the suggestion was written.
			commits: commits(
				appCommit('ofd-anon-pr-bot', '2026-10-31T09:00:00Z'),
				userCommit('maintainer', '2026-11-01T10:30:00Z')
			),
			reviewThreads: {
				totalCount: 2,
				nodes: [
					// Committing a suggestion outdates its thread; this one was resolved too.
					thread(NIGHT, 3, [committed], {
						isResolved: true,
						isOutdated: true,
						line: null,
						originalLine: 3
					}),
					thread(NIGHT, 4, [pending], { isOutdated: true, line: null, originalLine: 4 })
				]
			}
		});
		invalidateFeedback(4242);

		const feedback = await getPrFeedback(4242, 'token');

		expect(feedback!.items.map((i) => [i.id, i.applied, i.outdated])).toEqual([
			[`t${committed.databaseId}`, 'reviewer', true],
			[`t${pending.databaseId}`, undefined, true]
		]);
		expect(feedback!.items[0].body).toBe('Typo.\n\nChanged by the reviewer:\n  "name": "Night Sapphire",');
		expect(feedback!.items[0].location).toMatchObject({ pointer: '/name', label: 'name' });
		expect(feedback!.items[1].body).toBe('Wrong hex.\n\nSuggested change:\n  "color_hex": "#445566"');
		// One read per (commit, path), shared with locating the items.
		expect(gh.reads.sort()).toEqual([`head:${NIGHT}`, `orig:${NIGHT}`]);
	});
});

describe('contributor replies', () => {
	const bot = { login: 'ofd-anon-pr-bot', __typename: 'Bot' };
	const botPr = (o: Partial<RawPullRequest>) =>
		pr({
			author: bot,
			headRefName: 'ofd-anon-4df9035c-eff0-4bfc-b4df-4c109ec197cc',
			headRepository: { name: 'test-repo', owner: { login: 'TestOwner' } },
			...o
		});
	const replyBody = (text: string, to?: string) =>
		`${replyMarker(to)}\n💬 **Reply from the contributor** (sent from the web editor)\n\n> In reply to [maintainer](https://x): Why?\n\n${text}`;

	it('reads the marker', () => {
		expect(parseReplyMarker('<!-- ofd-reply -->\nHi')).toEqual({ inReplyTo: null });
		expect(parseReplyMarker('<!-- ofd-reply:c12 -->\nHi')).toEqual({ inReplyTo: 'c12' });
		expect(parseReplyMarker('Hi <!-- ofd-reply -->')).toBeNull();
	});

	it("collects the bot's marked replies on a bot PR, never as feedback", () => {
		const question = comment(human('maintainer'), 'Where is this colour from?', '2026-11-01T10:00:00Z');
		const answer = comment(bot, replyBody('From the spool label.', `c${question.databaseId}`), '2026-11-01T11:00:00Z');
		const ask = comment(bot, replyBody('Is anything else missing?'), '2026-11-01T12:00:00Z');
		const unmarked = comment(bot, 'Returned for changes …', '2026-11-01T12:30:00Z');
		const inline = threadComment(human('maintainer'), 'Is this hex right?', 1, null, '2026-11-01T10:00:00Z');
		const inlineAnswer = threadComment(bot, replyBody('Yes, measured.'), null, inline.databaseId, '2026-11-01T11:00:00Z');

		const result = selectFeedback(
			botPr({
				comments: { totalCount: 4, nodes: [question, answer, ask, unmarked] },
				reviewThreads: { totalCount: 1, nodes: [thread(VARIANT, 5, [inline, inlineAnswer])] }
			})
		);

		expect(result.items.map((i) => i.id)).toEqual([`c${question.databaseId}`, `t${inline.databaseId}`]);
		expect(result.items[1].thread).toBe(`t${inline.databaseId}`);
		expect(result.replies).toEqual([
			expect.objectContaining({ id: `c${answer.databaseId}`, body: 'From the spool label.', inReplyTo: `c${question.databaseId}` }),
			expect.objectContaining({
				id: `t${inlineAnswer.databaseId}`,
				body: 'Yes, measured.',
				inReplyTo: `t${inline.databaseId}`,
				thread: `t${inline.databaseId}`
			}),
			expect.objectContaining({ id: `c${ask.databaseId}`, body: 'Is anything else missing?', inReplyTo: null })
		]);
	});

	it('ignores a marker from anyone but the PR author', () => {
		const forged = comment(human('someone'), replyBody('I am the contributor'));
		const otherBotReply = comment(otherBot, replyBody('Me too'));
		const result = selectFeedback(botPr({ comments: { totalCount: 2, nodes: [forged, otherBotReply] } }));
		expect(result.replies).toEqual([]);
		// A person's comment still counts as feedback, marker or not.
		expect(result.items.map((i) => i.id)).toEqual([`c${forged.databaseId}`]);
	});

	it("on a fork PR, the author's own comments and thread answers are replies", () => {
		const author = human('contributor');
		const general = comment(author, 'I took the values from the datasheet.');
		const command = comment(author, '/rerun');
		const inline = threadComment(human('maintainer'), 'Source?', 1);
		const answer = threadComment(author, 'The TDS, page 2.', null, inline.databaseId);
		const ownNote = threadComment(author, '💬 **From the contributor:** kept as is', 2);

		const result = selectFeedback(
			pr({
				author,
				headRefName: 'ofd-changes-1793377165446',
				comments: { totalCount: 2, nodes: [general, command] },
				reviewThreads: {
					totalCount: 2,
					nodes: [thread(VARIANT, 5, [inline, answer]), thread(VARIANT, 9, [ownNote])]
				}
			})
		);

		expect(result.replies.map((r) => [r.id, r.inReplyTo])).toEqual([
			[`c${general.databaseId}`, null],
			[`t${answer.databaseId}`, `t${inline.databaseId}`]
		]);
		expect(result.items.map((i) => i.id)).toEqual([`t${inline.databaseId}`]);
	});
});

describe('line → JSON pointer', () => {
	const sizes = JSON.stringify(
		[
			{
				filament_weight: 1000,
				diameter: 1.75,
				purchase_links: [
					{ store_id: 'sunlu', url: 'https://sunlu.com/x' },
					{ store_id: 'amazon_us', url: 'https://www.amazon.com/dp/B0F6T4N2HB' }
				]
			}
		],
		null,
		2
	);
	const lineOf = (needle: string) => sizes.split('\n').findIndex((l) => l.includes(needle)) + 1;

	it('finds the property on a line', () => {
		expect(jsonPathAtLine(sizes, lineOf('B0F6T4N2HB'))).toEqual([0, 'purchase_links', 1, 'url']);
		expect(jsonPathAtLine(sizes, lineOf('"diameter"'))).toEqual([0, 'diameter']);
	});

	it('resolves an object-opening line to the array element', () => {
		const line =
			sizes.split('\n').findIndex((l, i) => l.trim() === '{' && i > lineOf('purchase_links') - 1) +
			1;
		expect(jsonPathAtLine(sizes, line)).toEqual([0, 'purchase_links', 0]);
	});

	it('handles the root, out-of-range lines and non-JSON', () => {
		expect(jsonPathAtLine(sizes, 1)).toEqual([]);
		expect(jsonPathAtLine(sizes, 0)).toBeNull();
		expect(jsonPathAtLine(sizes, 10_000)).toBeNull();
		expect(jsonPathAtLine('not json', 1)).toBeNull();
	});

	it('finds the line of a path, the inverse of jsonPathAtLine', () => {
		const line = lineOfPath(sizes, [0, 'purchase_links', 1, 'url']);
		expect(line).toBe(lineOf('B0F6T4N2HB'));
		expect(jsonPathAtLine(sizes, line!)).toEqual([0, 'purchase_links', 1, 'url']);
		expect(lineOfPath(sizes, [0, 'missing'])).toBeNull();
	});

	it('builds pointers and labels', () => {
		const pointer = pointerFromPath('/sizes', [0, 'purchase_links', 1, 'url']);
		expect(pointer).toBe('/sizes/0/purchase_links/1/url');
		expect(labelFromPointer(pointer)).toBe('sizes › 1 › purchase links › 2 › url');
		expect(pointerFromPath('', ['a/b', 'c~d'])).toBe('/a~1b/c~0d');
		expect(labelFromPointer('')).toBeNull();
	});
});

describe('feedbackToText', () => {
	it('numbers items with where and who', () => {
		const text = feedbackToText([
			{
				id: 't1',
				kind: 'inline',
				source: 'ai',
				author: 'github-actions',
				body: 'Misspelled.',
				url: '',
				createdAt: '',
				outdated: false,
				location: {
					repoPath: 'data/x/brand.json',
					line: 3,
					entityPath: 'brands/x',
					entityType: 'brand',
					pointer: '/name',
					label: 'name'
				}
			},
			{
				id: 'c1',
				kind: 'comment',
				source: 'maintainer',
				author: 'maintainer',
				body: 'Thanks!',
				url: '',
				createdAt: '',
				outdated: false
			}
		]);
		expect(text).toBe(
			'1. brands/x (name), from Automated review:\nMisspelled.\n\n2. General, from maintainer:\nThanks!'
		);
	});
});
