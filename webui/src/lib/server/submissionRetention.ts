/**
 * Applies the submitter-email retention period (submissionStore.RETENTION_DAYS) once at start-up
 * and then daily: first records PRs that were merged or closed without the webhook reaching us,
 * then clears the email and stored changes of submissions closed long enough ago.
 *
 * Started from hooks.server.ts.
 */
import { env as privateEnv } from '$env/dynamic/private';
import { getPullRequest } from './github';
import { getInstallationToken } from './githubApp';
import { loaded, pruneExpired, reconcileOpenSubmissions } from './submissionStore';

const DAY_MS = 24 * 60 * 60 * 1000;

let started = false;

export async function applyRetention(): Promise<void> {
	await loaded;
	const owner = privateEnv.GITHUB_UPSTREAM_OWNER;
	const repo = privateEnv.GITHUB_UPSTREAM_REPO;
	if (owner && repo) {
		let token: string | null = null;
		try {
			token = await getInstallationToken();
		} catch {
			token = null; // public repo: unauthenticated requests still work, just rate-limited
		}
		await reconcileOpenSubmissions((prNumber) => getPullRequest(token, owner, repo, prNumber));
	}
	await pruneExpired();
}

export function startRetentionJob(): void {
	if (started) return;
	started = true;
	const run = () =>
		applyRetention().catch((err) =>
			console.warn('[Submissions] Retention job failed:', (err as Error).message)
		);
	run();
	setInterval(run, DAY_MS).unref();
}
