import { withTranslationValidation } from './withTranslationValidation';

const createTranslator = (translate: (text: string) => Promise<string>) => ({
	translate: (text: string) => translate(text),
	translateBatch: (texts: string[]) =>
		Promise.all(texts.map((text) => translate(text))),
	checkLimitExceeding: () => 0,
	getLengthLimit: () => 1000,
	getRequestsTimeout: () => 0,
});

test('passes a normal translation through', async () => {
	const translator = withTranslationValidation(
		createTranslator(() => Promise.resolve('Die Katze schlaft.')),
	);

	await expect(translator.translate('The cat sleeps.', 'en', 'de')).resolves.toBe(
		'Die Katze schlaft.',
	);
});

test('reports a translation without letters as an error', async () => {
	const translator = withTranslationValidation(
		createTranslator(() => Promise.resolve('.')),
	);

	await expect(translator.translate('The cat sleeps.', 'en', 'de')).rejects.toThrow(
		'broken translation',
	);
});

test('keeps a translation for a text without letters', async () => {
	const translator = withTranslationValidation(
		createTranslator((text) => Promise.resolve(text)),
	);

	await expect(translator.translate('1.2', 'en', 'de')).resolves.toBe('1.2');
});

test('reports a batch with a broken translation as an error', async () => {
	const translator = withTranslationValidation(
		createTranslator((text) =>
			Promise.resolve(text === 'second' ? '.' : 'Die Katze schlaft.'),
		),
	);

	await expect(
		translator.translateBatch(['first', 'second'], 'en', 'de'),
	).rejects.toThrow('broken translation');
});

test('keeps untranslated texts as null in a batch', async () => {
	const translator = withTranslationValidation({
		...createTranslator(() => Promise.resolve('Die Katze schlaft.')),
		translateBatch: () => Promise.resolve(['Die Katze schlaft.', null]),
	});

	await expect(
		translator.translateBatch(['first', 'second'], 'en', 'de'),
	).resolves.toEqual(['Die Katze schlaft.', null]);
});
