const LETTER_PATTERN = /\p{L}/u;

/**
 * A translation that contains no letters for a text that has letters is a broken
 * provider response: a free translation endpoint may answer with an empty or
 * punctuation-only result when it throttles a burst of requests.
 */
export const isDegenerateTranslation = (sourceText: string, translatedText: string) =>
	LETTER_PATTERN.test(sourceText) && !LETTER_PATTERN.test(translatedText);
