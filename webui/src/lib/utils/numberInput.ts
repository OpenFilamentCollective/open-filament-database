/**
 * Wheel handler for `<input type="number">`: drop focus so the wheel scrolls the page
 * instead of stepping the value.
 *
 * Chromium steps a focused number input by its `step` (1 by default) for every wheel
 * notch over it whenever any wheel listener is in the event path — a browser extension
 * is enough — while still scrolling the page, so the change goes unnoticed. A contributor
 * who types 750 into a spool weight and then scrolls on submits 748 (#929, #932 shipped
 * 748, 497, 248 and 999). Blurring before the browser's default action leaves the value
 * alone; the page still scrolls as normal.
 *
 * Usage: `<input type="number" onwheel={blurOnWheel} … />`
 */
export function blurOnWheel(event: WheelEvent): void {
	const input = event.currentTarget;
	if (input instanceof HTMLElement && document.activeElement === input) input.blur();
}
