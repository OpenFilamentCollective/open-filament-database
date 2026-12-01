/**
 * Where a submission stands for its contributor (submissionContext.submissionStatus).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));

import { submissionStatus } from '$lib/server/submissionContext';
import type { AppliedBy } from '$lib/types/feedback';

const open = { merged: false, state: 'open' } as any;
let nextId = 1;
const item = (
	createdAt: string,
	extra: Partial<{
		id: string;
		kind: 'comment' | 'review' | 'inline';
		thread: string;
		applied: AppliedBy;
	}> = {}
) => ({ id: `c${nextId++}`, kind: 'comment' as const, createdAt, ...extra });
const reply = (
	createdAt: string,
	extra: Partial<{ inReplyTo: string | null; thread: string }> = {}
) => ({ id: `c${nextId++}`, body: 'answer', url: '', createdAt, inReplyTo: null, ...extra });

describe('submissionStatus', () => {
	it('an open PR with feedback needs the contributor', () => {
		expect(submissionStatus(open, undefined, [item('2026-11-01T00:00:00Z')])).toBe('feedback');
		expect(submissionStatus(open, undefined, [])).toBe('open');
	});

	it('a suggestion already applied leaves the contributor nothing to do', () => {
		const applied = item('2026-11-01T00:00:00Z', { kind: 'inline', applied: 'reviewer' });
		expect(submissionStatus(open, undefined, [applied])).toBe('open');
		expect(submissionStatus(open, undefined, [applied, item('2026-11-01T00:00:00Z')])).toBe(
			'feedback'
		);
	});

	it('is back with the reviewer once fixes were sent after all the feedback', () => {
		const items = [item('2026-11-01T00:00:00Z')];
		expect(submissionStatus(open, undefined, items, '2026-11-02T00:00:00Z')).toBe('open');
		// New feedback after the fix: the contributor is needed again.
		expect(
			submissionStatus(
				open,
				undefined,
				[...items, item('2026-11-03T00:00:00Z')],
				'2026-11-02T00:00:00Z'
			)
		).toBe('feedback');
	});

	it('a reply answers the item it names, and its thread', () => {
		const q = item('2026-11-01T00:00:00Z', { id: 'c10' });
		const inline = item('2026-11-01T00:00:00Z', { id: 't20', kind: 'inline', thread: 't20' });
		expect(
			submissionStatus(open, undefined, [q], null, [
				reply('2026-11-02T00:00:00Z', { inReplyTo: 'c10' })
			])
		).toBe('open');
		// A reply written before the item doesn't answer it.
		expect(
			submissionStatus(open, undefined, [q], null, [
				reply('2026-10-30T00:00:00Z', { inReplyTo: 'c10' })
			])
		).toBe('feedback');
		// A thread reply answers every earlier comment in that thread.
		const followUp = item('2026-11-01T01:00:00Z', { id: 't21', kind: 'inline', thread: 't20' });
		expect(
			submissionStatus(open, undefined, [inline, followUp], null, [
				reply('2026-11-02T00:00:00Z', { inReplyTo: 't20', thread: 't20' })
			])
		).toBe('open');
	});

	it('a general reply (a question, or a fork author\'s own comment) answers nothing', () => {
		const general = item('2026-11-01T00:00:00Z');
		const inline = item('2026-11-01T00:00:00Z', { id: 't30', kind: 'inline', thread: 't30' });
		const question = reply('2026-11-02T00:00:00Z');
		expect(submissionStatus(open, undefined, [general], null, [question])).toBe('feedback');
		expect(submissionStatus(open, undefined, [general, inline], null, [question])).toBe('feedback');
	});

	it('closed PRs follow their outcome', () => {
		const closed = { merged: false, state: 'closed' } as any;
		expect(submissionStatus({ merged: true, state: 'closed' } as any, undefined, [])).toBe(
			'merged'
		);
		expect(submissionStatus(closed, { outcome: 'returned' } as any, [])).toBe('returned');
		expect(submissionStatus(closed, { outcome: 'rejected' } as any, [])).toBe('rejected');
		expect(submissionStatus(closed, undefined, [])).toBe('closed');
	});
});
