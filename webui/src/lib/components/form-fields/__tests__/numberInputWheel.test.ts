/**
 * The mouse wheel must not step a focused number input.
 *
 * Chromium steps a focused `<input type="number">` once per wheel notch while the page
 * scrolls on, so spool weights typed as 750 / 500 / 250 / 1000 were submitted as
 * 748 / 497 / 248 / 999 (#929, #932). jsdom doesn't step inputs on wheel, so these tests
 * pin the guard instead: a wheel over a focused number input takes focus away, which is
 * what stops the browser stepping it.
 */
import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import SizeCard from '../SizeCard.svelte';
import NumberField from '../NumberField.svelte';

async function wheelWhileFocused(input: HTMLInputElement) {
	// Svelte attaches wheel listeners in a microtask after mount.
	await tick();
	input.focus();
	expect(document.activeElement).toBe(input);
	await fireEvent.wheel(input, { deltaY: 100 });
}

describe('number inputs ignore the mouse wheel', () => {
	it.each(['weight', 'spool-weight', 'core-diameter'])(
		'SizeCard %s input drops focus on wheel and keeps its value',
		async (field) => {
			const value = {
				filament_weight: 750,
				diameter: 1.75,
				empty_spool_weight: 250,
				spool_core_diameter: 100,
				discontinued: false,
				purchase_links: []
			};
			render(SizeCard, {
				id: 1,
				value,
				index: 0,
				stores: [],
				canRemove: false,
				onRemove: () => {},
				onAddLink: () => {},
				onRemoveLink: () => {}
			});
			const input = document.getElementById(`size-1-${field}`) as HTMLInputElement;
			const before = input.value;

			await wheelWhileFocused(input);

			expect(document.activeElement).not.toBe(input);
			expect(input.value).toBe(before);
		}
	);

	it('NumberField drops focus on wheel', async () => {
		render(NumberField, { value: 1.24, id: 'density', label: 'Density' });
		const input = document.getElementById('density') as HTMLInputElement;

		await wheelWhileFocused(input);

		expect(document.activeElement).not.toBe(input);
		expect(input.value).toBe('1.24');
	});
});
