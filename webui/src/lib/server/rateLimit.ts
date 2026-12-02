/**
 * Simple in-memory IP-based rate limiter for anonymous submissions.
 * Sliding window counter per IP address.
 */
import { env as privateEnv } from '$env/dynamic/private';

interface RateEntry {
	timestamps: number[];
}

const entries = new Map<string, RateEntry>();
const WINDOW_MS = 60 * 60 * 1000; // 1 hour

function getLimit(): number {
	return parseInt(privateEnv.ANON_RATE_LIMIT_PER_HOUR || '5', 10);
}

/** Remove timestamps outside the sliding window */
function prune(entry: RateEntry, now: number): void {
	entry.timestamps = entry.timestamps.filter(t => now - t < WINDOW_MS);
}

/**
 * Check if the given key (an IP, or `<action>:<ip>`) is allowed another attempt within the
 * hour: `limit` of them, by default ANON_RATE_LIMIT_PER_HOUR. Records the attempt if allowed.
 */
export function checkRateLimit(
	ip: string,
	limit: number = getLimit()
): { allowed: boolean; retryAfterMs?: number } {
	const now = Date.now();

	let entry = entries.get(ip);
	if (!entry) {
		entry = { timestamps: [] };
		entries.set(ip, entry);
	}

	prune(entry, now);

	if (entry.timestamps.length >= limit) {
		const oldestInWindow = entry.timestamps[0];
		const retryAfterMs = WINDOW_MS - (now - oldestInWindow);
		return { allowed: false, retryAfterMs };
	}

	entry.timestamps.push(now);
	return { allowed: true };
}

/**
 * Take one attempt from each of several limits at once: none is used up unless all of them
 * allow it. `refund()` gives the attempts back, for a request that ended up doing nothing (so
 * retrying after an error doesn't lock someone out).
 */
export function takeRateLimits(
	limits: { key: string; limit: number }[]
): { allowed: true; refund: () => void } | { allowed: false; retryAfterMs: number } {
	const now = Date.now();
	const list = limits.map(({ key, limit }) => {
		let entry = entries.get(key);
		if (!entry) {
			entry = { timestamps: [] };
			entries.set(key, entry);
		}
		prune(entry, now);
		return { entry, limit };
	});
	const blocked = list.filter(({ entry, limit }) => entry.timestamps.length >= limit);
	if (blocked.length > 0) {
		const retryAfterMs = Math.max(
			...blocked.map(({ entry }) => WINDOW_MS - (now - entry.timestamps[0]))
		);
		return { allowed: false, retryAfterMs };
	}
	for (const { entry } of list) entry.timestamps.push(now);
	let refunded = false;
	return {
		allowed: true,
		refund: () => {
			if (refunded) return;
			refunded = true;
			for (const { entry } of list) {
				const i = entry.timestamps.lastIndexOf(now);
				if (i !== -1) entry.timestamps.splice(i, 1);
			}
		}
	};
}

// Periodic cleanup of stale IPs (every 10 minutes)
setInterval(() => {
	const now = Date.now();
	for (const [ip, entry] of entries) {
		prune(entry, now);
		if (entry.timestamps.length === 0) {
			entries.delete(ip);
		}
	}
}, 10 * 60 * 1000).unref();
