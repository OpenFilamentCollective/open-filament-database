/**
 * GitHub webhook receiver for PR lifecycle events.
 * Looks up submission UUID from PR body, then fires external webhooks.
 *
 * Configure in GitHub repo settings:
 * - URL: https://your-domain.com/api/webhooks/github
 * - Content type: application/json
 * - Secret: (matches GITHUB_WEBHOOK_SECRET)
 * - Events: Pull requests, Pull request reviews
 */
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { verifyGitHubSignature, sendWebhook } from '$lib/server/webhooks';
import { extractUuidFromBody } from '$lib/server/anonBot';
import { getUuidByPrNumber, getEmailByUuidFromDb, updateStatus } from '$lib/server/submissionStore';
import { sendMergedEmail, sendClosedEmail, sendChangesRequestedEmail } from '$lib/server/email';
import { getInstallationToken } from '$lib/server/githubApp';
import { deleteBranch } from '$lib/server/github';
import { env as privateEnv } from '$env/dynamic/private';

export const POST: RequestHandler = async ({ request }) => {
	// 1. Read raw body for signature verification
	const rawBody = await request.text();

	// 2. Verify GitHub signature
	const signature = request.headers.get('x-hub-signature-256');
	if (!verifyGitHubSignature(rawBody, signature)) {
		return json({ error: 'Invalid signature' }, { status: 401 });
	}

	// 3. Parse event
	const event = request.headers.get('x-github-event');
	if (event !== 'pull_request' && event !== 'pull_request_review') {
		return json({ ok: true });
	}

	let payload: any;
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	// Handle pull_request_review events (changes requested)
	if (event === 'pull_request_review') {
		const review = payload.review;
		const pr = payload.pull_request;

		if (!review || !pr || review.state !== 'changes_requested') {
			return json({ ok: true });
		}

		let uuid = extractUuidFromBody(pr.body || '');
		if (!uuid) {
			uuid = getUuidByPrNumber(pr.number) ?? null;
		}
		if (!uuid) {
			return json({ ok: true });
		}

		updateStatus(uuid, 'changes_requested');

		sendWebhook({
			event: 'changes_requested' as const,
			uuid,
			prNumber: pr.number,
			timestamp: new Date().toISOString(),
			reviewComments: review.body || undefined
		});

		// Send email notification
		getEmailByUuidFromDb(uuid).then((crEmail) => {
			if (!crEmail) {
				console.log(`[Webhook] No email stored for uuid ${uuid}, skipping notification`);
				return;
			}
			console.log(`[Webhook] Sending changes_requested email to ${crEmail} for PR #${pr.number}`);
			sendChangesRequestedEmail(crEmail, pr.number, pr.html_url || pr._links?.html?.href || '', review.body || undefined)
				.catch((err: any) => console.error('[Webhook] Failed to send changes_requested email:', err));
		}).catch((err: any) => console.warn('Failed to look up email:', err.message));

		return json({ ok: true, uuid, event: 'changes_requested' });
	}

	// Handle pull_request events (closed/merged)
	const action = payload.action;
	const pr = payload.pull_request;

	if (!pr) return json({ ok: true });

	if (action !== 'closed' && action !== 'reopened') {
		return json({ ok: true });
	}

	// 4. Look up UUID
	let uuid = extractUuidFromBody(pr.body || '');
	if (!uuid) {
		uuid = getUuidByPrNumber(pr.number) ?? null;
	}

	if (!uuid) {
		return json({ ok: true });
	}

	// A reopened PR is open again: stop its retention clock and keep the email for notifications.
	if (action === 'reopened') {
		updateStatus(uuid, 'open');
		return json({ ok: true, uuid, event: 'reopened' });
	}

	// 5. Determine if merged or just closed
	const isMerged = pr.merged === true;
	const webhookEvent = isMerged ? ('merged' as const) : ('closed' as const);

	// 6. Update status in store
	updateStatus(uuid, isMerged ? 'merged' : 'closed', pr.closed_at);

	// 7. Fire external webhook (fire-and-forget)
	sendWebhook({
		event: webhookEvent,
		uuid,
		prNumber: pr.number,
		timestamp: new Date().toISOString()
	});

	// 8. Send email notification
	getEmailByUuidFromDb(uuid).then((email) => {
		if (!email) {
			console.log(`[Webhook] No email stored for uuid ${uuid}, skipping notification`);
			return;
		}
		const prUrl = pr.html_url || pr._links?.html?.href || '';
		console.log(`[Webhook] Sending ${webhookEvent} email to ${email} for PR #${pr.number}`);
		const sendFn = isMerged ? sendMergedEmail : sendClosedEmail;
		sendFn(email, pr.number, prUrl)
			.catch((err: any) => console.error(`[Webhook] Failed to send ${webhookEvent} email:`, err));
	}).catch((err: any) => console.warn('Failed to look up email:', err.message));

	// 9. Clean up the head branch (best-effort, fire-and-forget)
	const headRef = pr.head?.ref;
	if (headRef?.startsWith('ofd-anon-')) {
		getInstallationToken()
			.then((token) =>
				deleteBranch(
					token,
					privateEnv.GITHUB_UPSTREAM_OWNER!,
					privateEnv.GITHUB_UPSTREAM_REPO!,
					headRef
				)
			)
			.catch((err: any) =>
				console.warn(`Branch cleanup failed for ${headRef}:`, err.message)
			);
	}

	return json({ ok: true, uuid, event: webhookEvent });
};
