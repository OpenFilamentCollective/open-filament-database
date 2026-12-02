/**
 * The contribution terms every submission must accept (CONTRIBUTING.md, "Contribution terms").
 *
 * The full text lives in docs/contribution-terms/v<version>.md and is never edited once
 * published; a change means a new file and a new version here, in ofd/contribution_terms.py and
 * in the links in CONTRIBUTING.md and the PR templates (tests/test_contribution_terms.py checks
 * they agree). The wizard sends the version the user ticked the box for, the submit endpoints
 * reject anything else, and the PR body records it with a link to that exact text.
 */
export const CONTRIBUTION_TERMS_VERSION = '1.0';

/** Links to the text of this exact version, which never changes. */
export const CONTRIBUTION_TERMS_URL =
	'https://github.com/OpenFilamentCollective/open-filament-database/blob/main/docs/contribution-terms/v1.0.md';

export const CONTRIBUTION_TERMS_REQUIRED_ERROR =
	'Please accept the contribution terms before submitting. If you already did, reload the page and try again.';

/** True when the request body carries agreement to the current terms. */
export function acceptedCurrentTerms(body: unknown): boolean {
	return (
		typeof body === 'object' &&
		body !== null &&
		(body as { acceptedTerms?: unknown }).acceptedTerms === CONTRIBUTION_TERMS_VERSION
	);
}

/** True when a PR body records that its submitter accepted the terms (the line below). */
export function bodyRecordsAcceptance(body: string | null | undefined): boolean {
	return /The submitter accepted the \[contribution terms\]/.test(body ?? '');
}

/**
 * The line a PR body ends with when its submitter accepted the terms in the editor. A revision
 * continues the same submission, so a resubmission of a returned PR carries the line over from
 * the original PR only if that one had it (revision.ts).
 */
export const CONTRIBUTION_TERMS_PR_LINE = `*The submitter accepted the [contribution terms](${CONTRIBUTION_TERMS_URL}) (version ${CONTRIBUTION_TERMS_VERSION}).*`;
