// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Extension, Page } from 'puppeteer';
import { vi } from 'vitest';

import { clickElement } from './click';
import { selectOption } from './select';

export const TRANSLATOR_MODULE_OPTION_TITLE = 'Translation module';
export const SELECT_TRANSLATOR_MODE_OPTION_TITLE = 'Action on text selection';
export const USER_LANGUAGE_OPTION_TITLE = 'Your language';
export const EXCLUDE_SELECTORS_OPTION_TITLE =
	'Selectors to exclude from translation';
export const SELECT_TRANSLATOR_ENABLED_CHECKBOX =
	'Enable selected text translation';

export const BERGAMOT_TRANSLATOR = {
	id: 'BergamotTranslator',
	label: 'Bergamot - Offline translator',
} as const;

export const GOOGLE_TRANSLATOR = {
	id: 'GoogleTranslator',
	label: 'Google',
} as const;

export type TranslatorOption = {
	id: string;
	label: string;
};

export const resolveOptionsPageUrl = (extension: Extension) =>
	`chrome-extension://${extension.id}/pages/options/options.html`;

export const openOptionsPage = async (
	optionsPage: Page,
	extension: Extension,
) => {
	await optionsPage.goto(resolveOptionsPageUrl(extension), {
		waitUntil: 'domcontentloaded',
	});
	// Polled from Node: `page.waitForFunction` polls with `requestAnimationFrame`
	// by default, which is paused while the tab is in the background
	await vi.waitUntil(
		async () => {
			try {
				return await optionsPage.evaluate(
					() => document.querySelectorAll('.OptionsPage-OptionTitle').length > 0,
				);
			} catch {
				return false;
			}
		},
		{ timeout: 30_000, interval: 250 },
	);
};

const findSelectTriggerByTitle = (optionsPage: Page, title: string) =>
	optionsPage.evaluateHandle((sectionTitle: string) => {
		const titles = Array.from(
			document.querySelectorAll('.OptionsPage-OptionTitle'),
		);
		const titleElement = titles.find(
			(element) => (element.textContent ?? '').trim() === sectionTitle,
		);
		return (
			titleElement
				?.closest('.OptionsPage-OptionSection')
				?.querySelector('button[role="listbox"]') ?? null
		);
	}, title);

const readSelectLabelByTitle = (optionsPage: Page, title: string) =>
	optionsPage.evaluate((sectionTitle: string) => {
		const titles = Array.from(
			document.querySelectorAll('.OptionsPage-OptionTitle'),
		);
		const titleElement = titles.find(
			(element) => (element.textContent ?? '').trim() === sectionTitle,
		);
		return (
			titleElement
				?.closest('.OptionsPage-OptionSection')
				?.querySelector('button[role="listbox"]')
				?.getAttribute('aria-label') ?? ''
		);
	}, title);

/**
 * Selects an option in a settings Select control found by its option title and
 * verifies the widget displays the chosen label.
 */
export const setSelectOptionByTitle = async (
	optionsPage: Page,
	title: string,
	label: string,
) => {
	await selectOption(optionsPage, {
		description: title,
		label,
		findTrigger: () => findSelectTriggerByTitle(optionsPage, title),
		readValue: () => readSelectLabelByTitle(optionsPage, title),
	});
};

const findCheckboxByLabel = (optionsPage: Page, label: string) =>
	optionsPage.evaluateHandle((checkboxLabel: string) => {
		const inputs = Array.from(
			document.querySelectorAll('input[type="checkbox"]'),
		) as HTMLInputElement[];

		// The checkbox widget renders the label as a sibling linked by
		// `aria-labelledby`/`for`, so resolve the text through that relation
		const readLabelText = (input: HTMLInputElement) => {
			const labelledBy = input.getAttribute('aria-labelledby');
			const labelledElement = labelledBy
				? document.getElementById(labelledBy)
				: null;
			if (labelledElement !== null) {
				return (labelledElement.textContent ?? '').trim();
			}

			const forLabel = input.id
				? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)
				: null;
			if (forLabel !== null) {
				return (forLabel.textContent ?? '').trim();
			}

			const root = input.closest('label') ?? input.parentElement;
			return (root?.textContent ?? '').trim();
		};

		return (
			inputs.find(
				(candidate) =>
					readLabelText(candidate) === checkboxLabel ||
					candidate.getAttribute('aria-label') === checkboxLabel,
			) ?? null
		);
	}, label);

const readCheckboxState = (optionsPage: Page, label: string) =>
	optionsPage.evaluate((checkboxLabel: string) => {
		const inputs = Array.from(
			document.querySelectorAll('input[type="checkbox"]'),
		) as HTMLInputElement[];

		const readLabelText = (input: HTMLInputElement) => {
			const labelledBy = input.getAttribute('aria-labelledby');
			const labelledElement = labelledBy
				? document.getElementById(labelledBy)
				: null;
			if (labelledElement !== null) {
				return (labelledElement.textContent ?? '').trim();
			}

			const forLabel = input.id
				? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)
				: null;
			if (forLabel !== null) {
				return (forLabel.textContent ?? '').trim();
			}

			const root = input.closest('label') ?? input.parentElement;
			return (root?.textContent ?? '').trim();
		};

		const input = inputs.find(
			(candidate) =>
				readLabelText(candidate) === checkboxLabel ||
				candidate.getAttribute('aria-label') === checkboxLabel,
		);
		return input ? input.checked : null;
	}, label);

/**
 * Toggles a settings checkbox found by its visible label.
 */
export const setCheckboxByLabel = async (
	optionsPage: Page,
	label: string,
	checked: boolean,
) => {
	const current = await readCheckboxState(optionsPage, label);
	if (current === null) {
		throw new Error(`Checkbox "${label}" is not found on the options page.`);
	}
	if (current === checked) return;

	const input = (await findCheckboxByLabel(optionsPage, label)).asElement();
	if (input === null) {
		throw new Error(`Checkbox "${label}" is not found on the options page.`);
	}

	await clickElement(input, `"${label}" checkbox`);
	await vi.waitUntil(
		async () => (await readCheckboxState(optionsPage, label)) === checked,
		{ timeout: 5_000, interval: 100 },
	);
};

const findTextareaByTitle = (optionsPage: Page, title: string) =>
	optionsPage.evaluateHandle((sectionTitle: string) => {
		const titles = Array.from(
			document.querySelectorAll('.OptionsPage-OptionTitle'),
		);
		const titleElement = titles.find(
			(element) => (element.textContent ?? '').trim() === sectionTitle,
		);
		return (
			titleElement
				?.closest('.OptionsPage-OptionSection')
				?.querySelector('textarea') ?? null
		);
	}, title);

const readTextareaValueByTitle = (optionsPage: Page, title: string) =>
	optionsPage.evaluate((sectionTitle: string) => {
		const titles = Array.from(
			document.querySelectorAll('.OptionsPage-OptionTitle'),
		);
		const titleElement = titles.find(
			(element) => (element.textContent ?? '').trim() === sectionTitle,
		);
		return (
			(
				titleElement
					?.closest('.OptionsPage-OptionSection')
					?.querySelector('textarea') as HTMLTextAreaElement | null
			)?.value ?? ''
		);
	}, title);

/**
 * Replaces the content of a multiline settings textarea (array<string> option)
 * found by its option title.
 */
export const setTextareaByTitle = async (
	optionsPage: Page,
	title: string,
	value: string,
) => {
	const textarea = (await findTextareaByTitle(optionsPage, title)).asElement();
	if (textarea === null) {
		throw new Error(`Textarea "${title}" is not found on the options page.`);
	}

	await clickElement(textarea, `"${title}" textarea`);
	await optionsPage.keyboard.down('Control');
	await optionsPage.keyboard.press('KeyA');
	await optionsPage.keyboard.up('Control');
	await optionsPage.keyboard.press('Backspace');
	await optionsPage.keyboard.type(value);

	await vi.waitUntil(
		async () => (await readTextareaValueByTitle(optionsPage, title)) === value,
		{ timeout: 5_000, interval: 100 },
	);
};

export const saveOptions = async (optionsPage: Page) => {
	await optionsPage
		.locator('::-p-text-normalized(Save changes)')
		.setTimeout(10_000)
		.click();
};

/**
 * Waits until the stored app config (chrome.storage.local `appConfig`) has the
 * expected value at a dotted `configPath`, e.g. `selectTranslator.mode`.
 *
 * Polled from Node for the same reason as the content script readiness ping:
 * `page.waitForFunction` polls with `requestAnimationFrame`, which is paused in
 * background tabs.
 */
export const waitForStoredAppConfig = async (
	optionsPage: Page,
	configPath: string,
	expected: unknown,
) => {
	await vi.waitUntil(
		async () => {
			try {
				return await optionsPage.evaluate(
					async (params: { path: string; expected: unknown }) => {
						const extensionGlobal = globalThis as unknown as {
							chrome?: {
								storage?: {
									local?: {
										get(key: string): Promise<Record<string, unknown>>;
									};
								};
							};
						};

						const stored =
							await extensionGlobal.chrome?.storage?.local?.get('appConfig');
						let current = stored?.['appConfig'] as unknown;

						for (const segment of params.path.split('.')) {
							if (current === null || typeof current !== 'object') return false;
							current = (current as Record<string, unknown>)[segment];
						}

						return JSON.stringify(current) === JSON.stringify(params.expected);
					},
					{ path: configPath, expected },
				);
			} catch {
				return false;
			}
		},
		{ timeout: 15_000, interval: 250 },
	);
};

/**
 * Selects a translator module in the real extension settings UI and saves the
 * config.
 */
export const configureTranslatorInOptions = async (
	optionsPage: Page,
	extension: Extension,
	translator: TranslatorOption,
) => {
	await openOptionsPage(optionsPage, extension);
	await setSelectOptionByTitle(
		optionsPage,
		TRANSLATOR_MODULE_OPTION_TITLE,
		translator.label,
	);
	await saveOptions(optionsPage);
	await waitForStoredAppConfig(optionsPage, 'translatorModule', translator.id);
};
