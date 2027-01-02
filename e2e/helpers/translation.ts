// cspell:ignore e2e E2E

const LETTER_PATTERN = /\p{L}/gu;

const countLetters = (text: string) => text.match(LETTER_PATTERN)?.length ?? 0;

/**
 * True when the source text has letters and the translation has none, e.g. the
 * translation is only a sentence terminator `.`.
 */
export const isDegenerateTranslation = (
	sourceText: string,
	translatedText: string,
) => countLetters(sourceText) > 0 && countLetters(translatedText) === 0;

/**
 * True when the translation kept only a small fraction of the source letters,
 * e.g. page paragraphs replaced with `.` while an excluded heading survived.
 */
export const isCollapsedTranslation = (
	sourceText: string,
	translatedText: string,
) => {
	const sourceLetters = countLetters(sourceText);
	return sourceLetters > 0 && countLetters(translatedText) * 4 < sourceLetters;
};

/**
 * Error for a degraded provider response. The free translation endpoints used
 * by the tests throttle bursts of parallel requests and may answer with an
 * empty or punctuation-only translation, which the extension renders as-is.
 */
export const degenerateTranslationError = (
	sourceText: string,
	translatedText: string,
) =>
	new Error(
		`Translator returned no usable text: "${translatedText}" for "${sourceText}".\n` +
			'This is a degraded response from the online translation provider ' +
			'(the free Google endpoints throttle bursts of parallel requests), ' +
			'not a product regression.\n' +
			'Retry the run or lower E2E_WORKERS.',
	);
