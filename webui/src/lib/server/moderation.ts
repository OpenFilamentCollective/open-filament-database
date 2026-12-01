/**
 * Mask slurs and profanity in text a contributor sends, before it is posted on GitHub.
 *
 * Uses `obscenity`'s English dataset (which includes slurs) with its recommended
 * transformers, so leetspeak ("sh1t") and repeated letters are caught while words that merely
 * contain a match ("Scunthorpe", "assessment") are left alone. Matches are masked, keeping
 * their first letter ("s***"), and the rest of the text is posted as written. It is a word
 * list, not a classifier: hateful text in clean words gets through, and maintainers still
 * read everything.
 */
import {
	RegExpMatcher,
	TextCensor,
	asteriskCensorStrategy,
	englishDataset,
	englishRecommendedTransformers,
	keepStartCensorStrategy
} from 'obscenity';

const matcher = new RegExpMatcher({
	...englishDataset.build(),
	...englishRecommendedTransformers
});

const censor = new TextCensor().setStrategy(keepStartCensorStrategy(asteriskCensorStrategy()));

export function censorText(text: string): { text: string; censored: boolean } {
	const matches = matcher.getAllMatches(text, true);
	if (matches.length === 0) return { text, censored: false };
	return { text: censor.applyTo(text, matches), censored: true };
}
