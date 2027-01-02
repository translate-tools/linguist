import type { TranslatorInstanceMembers } from 'anylang/translators';

import { isDegenerateTranslation } from './isDegenerateTranslation';

const BROKEN_TRANSLATION_ERROR =
	'Translation module returned an empty or broken translation';

/**
 * Wraps a translator so a broken translation is reported as an error.
 *
 * Free translation endpoints may answer with an empty or punctuation-only result
 * when they throttle a burst of requests. Translators pass such a result through
 * as a successful translation, and `createFallbackTranslator` switches to the
 * next provider only when a translator throws — so a throttled provider leaves
 * users with a page of dots instead of a retry. Reporting it as an error makes
 * the fallback chain and the scheduler retries work.
 */
export const withTranslationValidation = (
	translator: TranslatorInstanceMembers,
): TranslatorInstanceMembers => ({
	translate: async (text, sourceLanguage, targetLanguage) => {
		const translatedText = await translator.translate(
			text,
			sourceLanguage,
			targetLanguage,
		);

		if (isDegenerateTranslation(text, translatedText)) {
			throw new Error(BROKEN_TRANSLATION_ERROR);
		}

		return translatedText;
	},

	translateBatch: async (texts, sourceLanguage, targetLanguage) => {
		const translatedTexts = await translator.translateBatch(
			texts,
			sourceLanguage,
			targetLanguage,
		);

		const hasBrokenTranslation = translatedTexts.some(
			(translatedText, index) =>
				translatedText !== null &&
				isDegenerateTranslation(texts[index] ?? '', translatedText),
		);
		if (hasBrokenTranslation) {
			throw new Error(BROKEN_TRANSLATION_ERROR);
		}

		return translatedTexts;
	},

	checkLimitExceeding: (text) => translator.checkLimitExceeding(text),
	getLengthLimit: () => translator.getLengthLimit(),
	getRequestsTimeout: () => translator.getRequestsTimeout(),
	...(translator.checkDirection
		? {
				checkDirection: (sourceLanguage: string, targetLanguage: string) =>
					translator.checkDirection?.(sourceLanguage, targetLanguage) ?? true,
			}
		: {}),
});
