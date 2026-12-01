/**
 * Email templates (email.ts): the call-to-action button, the feedback list, escaping.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('zeptomail', () => ({ SendMailClient: vi.fn() }));

import {
	changesRequestedEmail,
	emailButton,
	feedbackListHtml,
	feedbackListText,
	rejectedEmail,
	returnedEmail
} from '$lib/server/email';
import type { FeedbackItem } from '$lib/types/feedback';

const PR_URL = 'https://github.com/o/r/pull/827';
const PAGE = 'https://editor.example/submissions/827';

const items: FeedbackItem[] = [
	{
		id: 't1',
		kind: 'inline',
		source: 'ai',
		author: 'github-actions',
		body: 'The colour name is misspelled.',
		url: '',
		createdAt: '',
		outdated: false,
		location: {
			repoPath: 'data/insignia/PLA/glitter_pla/night_saphire/variant.json',
			line: 3,
			entityPath: 'brands/insignia/materials/PLA/filaments/glitter_pla/variants/night_saphire',
			entityType: 'variant',
			pointer: '/name',
			label: 'name'
		}
	},
	{
		id: 'c1',
		kind: 'comment',
		source: 'maintainer',
		author: 'maintainer',
		body: 'Use <b>the</b> datasheet & not the shop page.',
		url: '',
		createdAt: '',
		outdated: false
	}
];

describe('emailButton', () => {
	it('is a table cell button with the link and label, escaped', () => {
		const html = emailButton('https://x.example/a?b=1&c=2', 'Fix <it>');
		expect(html).toContain('<table role="presentation"');
		expect(html).toContain('href="https://x.example/a?b=1&amp;c=2"');
		expect(html).toContain('>Fix &lt;it&gt;</a>');
		expect(html).toContain('background-color: #3784e1');
	});
});

describe('returnedEmail', () => {
	it('lists the feedback and links the submission page with a button', () => {
		const email = returnedEmail(827, PR_URL, items, PAGE);
		expect(email.subject).toBe('Your filament submission needs a few changes');
		expect(email.html).toContain(`href="${PAGE}"`);
		expect(email.html).toContain('Fix it in the web editor</a>');
		expect(email.html).toContain('See it on GitHub');
		expect(email.html).toContain('night saphire · name');
		// Comment text is escaped, never rendered as HTML.
		expect(email.html).toContain('Use &lt;b&gt;the&lt;/b&gt; datasheet &amp; not the shop page.');
		expect(email.html).not.toContain('<b>the</b>');
		expect(email.text).toContain(`Fix it in the web editor: ${PAGE}`);
		expect(email.text).toContain('2 things to fix');
	});

	it('lists suggestions a reviewer applied apart, as already changed', () => {
		const applied: FeedbackItem = {
			...items[0],
			id: 't2',
			source: 'maintainer',
			author: 'maintainer',
			applied: 'reviewer',
			body: 'Changed by the reviewer:\n  "name": "Night Sapphire",'
		};
		const email = returnedEmail(827, PR_URL, [items[1], applied], PAGE);
		expect(email.text).toContain('sent it back with 1 thing to fix.');
		expect(email.text).toMatch(
			/Feedback:\n\n1\. General \(maintainer\):\nUse <b>the<\/b>[\s\S]*Already changed for you:\n.*\n\n1\. night saphire · name \(maintainer\):\nChanged by the reviewer:/
		);
		expect(email.html).toContain('<strong>Already changed for you</strong>');
		expect(email.html).toContain('border-left: 3px solid #16a34a');

		const onlyApplied = returnedEmail(827, PR_URL, [applied], PAGE);
		expect(onlyApplied.text).toContain('and sent it back.');
		expect(onlyApplied.text).not.toContain('Feedback:');
		expect(onlyApplied.text).not.toContain('to fix');
	});

	it('lists what the contributor applied, or nobody can tell who did, under a neutral heading', () => {
		const mine: FeedbackItem = {
			...items[0],
			id: 't3',
			source: 'maintainer',
			author: 'maintainer',
			applied: 'contributor',
			body: 'You already applied this:\n  "name": "Night Sapphire",'
		};
		const unsure: FeedbackItem = {
			...mine,
			id: 't4',
			applied: 'unknown',
			body: 'Already applied:\n  "color_hex": "#445566"'
		};
		const byReviewer: FeedbackItem = {
			...mine,
			id: 't5',
			applied: 'reviewer',
			body: 'Changed by the reviewer:\n  "td": 2'
		};

		const email = returnedEmail(827, PR_URL, [items[1], mine, unsure], PAGE);
		expect(email.text).not.toContain('Already changed for you');
		expect(email.text).toMatch(
			/Already applied:\nThese suggested changes are already in your submission\.\n\n1\. .*\nYou already applied this:[\s\S]*2\. .*\nAlready applied:/
		);
		expect(email.html).toContain('<strong>Already applied</strong>');
		expect(email.html).not.toContain('A reviewer already made these changes');

		// Both kinds: the reviewer's changes first, each under its own heading.
		const both = returnedEmail(827, PR_URL, [mine, byReviewer], PAGE);
		expect(both.text).toMatch(
			/Already changed for you:[\s\S]*Changed by the reviewer:[\s\S]*Already applied:\n[\s\S]*You already applied this:/
		);
	});

	it('falls back to a pull request button without a submission page', () => {
		const email = returnedEmail(827, PR_URL, items);
		expect(email.html).toContain(`href="${PR_URL}"`);
		expect(email.html).toContain('See it on GitHub</a>');
		expect(email.html).not.toContain('Fix it in the web editor</a>');
	});
});

describe('other emails', () => {
	it('changes requested quotes the review and lists every item', () => {
		const email = changesRequestedEmail(827, PR_URL, 'Please fix <these>', items, PAGE);
		expect(email.html).toContain('Please fix &lt;these&gt;');
		expect(email.html).toContain('All feedback so far');
		expect(email.html).toContain('Fix it in the web editor</a>');
	});

	it('changes requested lists applied suggestions apart from the feedback so far', () => {
		const applied: FeedbackItem = {
			...items[0],
			id: 't2',
			source: 'maintainer',
			author: 'maintainer',
			applied: 'reviewer',
			body: 'Changed by the reviewer:\n  "name": "Night Sapphire",'
		};
		const email = changesRequestedEmail(827, PR_URL, undefined, [items[1], applied], PAGE);
		expect(email.text).toMatch(
			/All feedback so far:\n\n1\. General \(maintainer\):\nUse <b>the<\/b> datasheet & not the shop page\.\n\nAlready changed for you:\n.*\n\n1\. night saphire · name \(maintainer\):\nChanged by the reviewer:\n.*\n\nFix it in the web editor:/
		);
		expect(email.html).toContain('<strong>All feedback so far</strong>');
		expect(email.html).toContain('<strong>Already changed for you</strong>');
		// The applied item is listed once, in its own section.
		expect(email.html.split('Changed by the reviewer:').length).toBe(2);

		const onlyApplied = changesRequestedEmail(827, PR_URL, undefined, [applied], PAGE);
		expect(onlyApplied.text).not.toContain('All feedback so far');
		expect(onlyApplied.text).toContain(
			'requested changes on your filament database submission.\n\nAlready changed for you:\n'
		);
		expect(onlyApplied.html).not.toContain('All feedback so far');

		const none = changesRequestedEmail(827, PR_URL, 'Please fix', [], PAGE);
		expect(none.text).toContain('Reviewer comments:\nPlease fix\n\nFix it in the web editor:');
	});

	it('rejected shows the reason and links the submission', () => {
		const email = rejectedEmail(827, PR_URL, 'Duplicate of #800', PAGE);
		expect(email.subject).toContain('was not accepted');
		expect(email.html).toContain('Duplicate of #800');
		expect(email.html).toContain('View your submission</a>');
	});

	it('numbers items in the text version', () => {
		expect(feedbackListText(items)).toBe(
			'1. night saphire · name (Automated review):\nThe colour name is misspelled.\n\n2. General (maintainer):\nUse <b>the</b> datasheet & not the shop page.'
		);
	});

	it('names a reviewer by their GitHub profile name, with the login after it', () => {
		const named = [{ ...items[1], author: 'coffandro', authorName: 'Frida Rosenaa' }];
		expect(feedbackListText(named)).toContain('General (Frida Rosenaa (coffandro)):');
		expect(feedbackListHtml(named)).toContain('· Frida Rosenaa (coffandro)</div>');
	});
});
