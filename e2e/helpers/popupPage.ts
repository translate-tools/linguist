// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Browser, Extension, Page, Target } from 'puppeteer';
import { vi } from 'vitest';

import { clickElement } from './click';
import { selectOption } from './select';
import {
	degenerateTranslationError,
	isDegenerateTranslation,
} from './translation';

/**
 * Opens the real extension action popup for the given page (as if the user
 * clicked the toolbar icon).
 */
export const openActionPopup = async (
	browser: Browser,
	extension: Extension,
	page: Page,
): Promise<Page> => {
	const popupUrl = `chrome-extension://${extension.id}/pages/popup/popup.html`;
	const findPopupTarget = () =>
		browser.waitForTarget(
			(target) =>
				(target.type() === 'page' || target.type() === 'other') &&
				target.url() === popupUrl,
			{ timeout: 10_000 },
		);

	const popupTargetPromise = findPopupTarget();
	await extension.triggerAction(page);

	let popupTarget: Target;
	try {
		popupTarget = await popupTargetPromise;
	} catch (error) {
		console.warn(
			`Popup target did not appear after triggerAction: ${String(error)}. ` +
				'Trying chrome.action.openPopup() from the service worker.',
		);

		const [serviceWorker] = extension.workers();
		if (serviceWorker === undefined) {
			throw error;
		}

		await serviceWorker.evaluate(async () => {
			const extensionGlobal = globalThis as unknown as {
				chrome?: { action?: { openPopup(): Promise<void> } };
			};
			await extensionGlobal.chrome?.action?.openPopup?.();
		});

		popupTarget = await findPopupTarget();
	}

	let popup: Page | null = null;
	if (popupTarget.type() === 'page') {
		popup = await popupTarget.page();
	}
	if (popup === null) {
		popup = await popupTarget.asPage();
	}

	return popup;
};

export const waitForPopupReady = async (popup: Page) => {
	await popup
		.locator('.PageTranslator-TranslateButton')
		.setTimeout(20_000)
		.waitHandle();
};

/**
 * Reads the selected source and target language labels of a language panel.
 * Scoped by `rootSelector` (`.PageTranslator` or `.TextTranslator`) because the
 * popup renders hidden tabs too.
 */
export const readLanguagePanelLabels = (
	popup: Page,
	rootSelector: string,
): Promise<string[]> =>
	popup.evaluate(
		(root: string) =>
			Array.from(
				document.querySelectorAll(
					`${root} .LanguagePanel-Select button[role="listbox"]`,
				),
			).map((element) => element.getAttribute('aria-label') ?? ''),
		rootSelector,
	);

export const readPageTranslatorLanguageLabels = (popup: Page) =>
	readLanguagePanelLabels(popup, '.PageTranslator');

export const readTextTranslatorLanguageLabels = (popup: Page) =>
	readLanguagePanelLabels(popup, '.TextTranslator');

export const readPageTranslatorCounters = async (
	popup: Page,
): Promise<Record<string, number | null>> =>
	popup.evaluate(() => {
		const counters: Record<string, number | null> = {};
		const elements = Array.from(
			document.querySelectorAll('.PageTranslator-Counter'),
		);

		for (const element of elements) {
			const label = (element.childNodes[0]?.textContent ?? '').trim();
			const valueText = (
				element.querySelector('.PageTranslator-CounterContent')?.textContent ?? ''
			).trim();
			const parsed = valueText === '' ? null : Number(valueText);

			if (label !== '') {
				counters[label] = parsed !== null && Number.isFinite(parsed) ? parsed : null;
			}
		}

		return counters;
	});

export const clickTranslatePageButton = async (popup: Page) => {
	await popup
		.locator('.PageTranslator-TranslateButton')
		.setTimeout(10_000)
		.click();
};

export const POPUP_TAB_LABELS = {
	translatePage: 'Page translation',
	translateText: 'Text translation',
} as const;

export const PAGE_TRANSLATOR_ACTION_LABELS = {
	translate: 'Translate page',
	showOriginal: 'Show original',
} as const;

export const TEXT_TRANSLATOR_RESULT_PLACEHOLDER = 'Translated text will be here';

const TRANSLATION_ERROR_TEXT_PATTERN = /^\[(?:Error|Unknown error)/i;

export type PopupTabInfo = {
	label: string;
	active: boolean;
};

export const waitForPopupTabs = async (popup: Page) => {
	// Polled from Node: `page.waitForFunction` polls with `requestAnimationFrame`
	// by default, which is paused in background tabs
	await vi.waitUntil(
		async () => {
			try {
				return await popup.evaluate(
					() => document.querySelectorAll('.TabsMenu-Tab').length > 0,
				);
			} catch {
				return false;
			}
		},
		{ timeout: 15_000, interval: 250 },
	);
};

export const readPopupTabs = (popup: Page): Promise<PopupTabInfo[]> =>
	popup.evaluate(() =>
		Array.from(document.querySelectorAll('.TabsMenu-Tab')).map((tab) => ({
			label: (tab.textContent ?? '').trim(),
			active: tab.classList.contains('TabsMenu-Tab_active'),
		})),
	);

export const switchPopupTab = async (popup: Page, label: string) => {
	const handle = await popup.evaluateHandle((tabLabel: string) => {
		const tabs = Array.from(document.querySelectorAll('.TabsMenu-Tab'));
		return tabs.find((tab) => (tab.textContent ?? '').trim() === tabLabel) ?? null;
	}, label);

	const tab = handle.asElement();
	if (tab === null) {
		throw new Error(`Popup tab "${label}" is not found`);
	}

	await clickElement(tab, `"${label}" popup tab`);
};

export const readPageTranslatorActionLabel = async (popup: Page) =>
	(
		await popup.evaluate(
			() =>
				document.querySelector('.PageTranslator-TranslateButton')?.textContent ?? '',
		)
	).trim();

export const typeTextForTranslation = async (popup: Page, text: string) => {
	await popup.locator('.TextTranslator textarea').setTimeout(10_000).click();
	await popup.keyboard.type(text);
};

export const readTextTranslatorResult = async (popup: Page) =>
	(
		await popup.evaluate(
			() =>
				document.querySelector('.TextTranslator-ResultText')?.textContent ?? '',
		)
	).trim();

/**
 * Waits until the popup text translator shows a translation for `inputText`.
 * Fails fast when the translator reports an error in the result area or returns
 * a degenerate result (no letters for a text with letters), which is how a
 * throttled online provider answers.
 */
export const waitForTextTranslationResult = async (
	popup: Page,
	inputText: string,
) => {
	let lastResult = 'the result area was never read';

	try {
		return await vi.waitUntil(
			async () => {
				const result = await readTextTranslatorResult(popup);
				lastResult = result;

				if (TRANSLATION_ERROR_TEXT_PATTERN.test(result)) {
					throw new Error(`Translation failed: ${result}`);
				}
				if (result === '' || result === '...' || result === inputText) {
					return undefined;
				}
				if (result === TEXT_TRANSLATOR_RESULT_PLACEHOLDER) return undefined;
				if (isDegenerateTranslation(inputText, result)) {
					throw degenerateTranslationError(inputText, result);
				}

				return result;
			},
			{ timeout: 30_000, interval: 250 },
		);
	} catch (error) {
		if (error instanceof Error) {
			error.message = `${error.message}\nLast result area text: "${lastResult}"`;
		}
		throw error;
	}
};

export const selectLanguageInPanel = async (
	popup: Page,
	rootSelector: string,
	role: 'from' | 'to',
	label: string,
) => {
	const index = role === 'from' ? 0 : 1;
	const selector = `${rootSelector} .LanguagePanel-Select button[role="listbox"]`;

	await selectOption(popup, {
		description: `${rootSelector} language (${role})`,
		label,
		findTrigger: () =>
			popup.evaluateHandle(
				(params: { selector: string; index: number }) =>
					Array.from(document.querySelectorAll(params.selector))[params.index] ??
					null,
				{ selector, index },
			),
		readValue: () =>
			popup.evaluate(
				(params: { selector: string; index: number }) =>
					Array.from(document.querySelectorAll(params.selector))[
						params.index
					]?.getAttribute('aria-label') ?? '',
				{ selector, index },
			),
	});
};

export const readTextTranslatorInput = (popup: Page) =>
	popup.evaluate(
		() =>
			(
				document.querySelector(
					'.TextTranslator textarea',
				) as HTMLTextAreaElement | null
			)?.value ?? '',
	);

export const clickSwapLanguages = async (popup: Page) => {
	const button = (
		await popup.evaluateHandle(
			() =>
				document.querySelector('.TextTranslator .LanguagePanel-Button') ?? null,
		)
	).asElement();
	if (button === null) {
		throw new Error('Swap languages button is not found in the text translator');
	}
	await clickElement(button, 'swap languages button');
};

export const closeActionPopup = async (popup: Page) => {
	const browser = popup.browser();
	const popupUrl = popup.url();
	await popup.close();
	await vi.waitUntil(
		() => !browser.targets().some((target) => target.url() === popupUrl),
		{ timeout: 5_000, interval: 100 },
	);
};

export const SITE_PREFERENCE_LABELS = {
	always: 'Always translate',
	never: 'Never translate',
} as const;

export const openPageTranslatorPreferences = async (popup: Page) => {
	const summary = (
		await popup.evaluateHandle(
			() => document.querySelector('.PageTranslator details summary') ?? null,
		)
	).asElement();
	if (summary === null) {
		throw new Error('Page translator preferences spoiler is not found');
	}

	await clickElement(summary, 'translation preferences spoiler');
	await popup.waitForFunction(
		() =>
			Array.from(document.querySelectorAll('.PageTranslator details')).some(
				(details) => (details as HTMLDetailsElement).open,
			),
		{ timeout: 5_000 },
	);
};

export const selectPageTranslatorSitePreference = async (
	popup: Page,
	hostname: string,
	label: string,
) => {
	const findTrigger = () =>
		popup.evaluateHandle((host: string) => {
			const options = Array.from(
				document.querySelectorAll('.PageTranslator-Option'),
			);
			const option = options.find((element) =>
				(
					element.querySelector('.PageTranslator-Header')?.textContent ?? ''
				).includes(host),
			);
			return option?.querySelector('button[role="listbox"]') ?? null;
		}, hostname);

	const readValue = () =>
		popup.evaluate((host: string) => {
			const options = Array.from(
				document.querySelectorAll('.PageTranslator-Option'),
			);
			const option = options.find((element) =>
				(
					element.querySelector('.PageTranslator-Header')?.textContent ?? ''
				).includes(host),
			);
			return (
				option
					?.querySelector('button[role="listbox"]')
					?.getAttribute('aria-label') ?? ''
			);
		}, hostname);

	await selectOption(popup, {
		description: `site preferences for ${hostname}`,
		label,
		findTrigger,
		readValue,
	});
};

export const readDictionaryButtonTitle = (popup: Page) =>
	popup.evaluate(
		() =>
			document
				.querySelector(
					'.TextTranslator button[title="Add to dictionary"], ' +
						'.TextTranslator button[title="Delete from dictionary"]',
				)
				?.getAttribute('title') ?? '',
	);

export const clickDictionaryButton = async (popup: Page) => {
	const button = (
		await popup.evaluateHandle(
			() =>
				document.querySelector(
					'.TextTranslator button[title="Add to dictionary"]',
				) ?? null,
		)
	).asElement();
	if (button === null) {
		throw new Error('Dictionary button is not found in the text translator');
	}
	await clickElement(button, 'add to dictionary button');
};

export const hasLanguageSuggestion = (popup: Page) =>
	popup.evaluate(
		() =>
			document.querySelectorAll('.TextTranslator-LanguageSuggestion').length > 0,
	);

export const applyLanguageSuggestion = async (popup: Page) => {
	const link = (
		await popup.evaluateHandle(
			() =>
				document.querySelector('.TextTranslator-LanguageSuggestion a') ?? null,
		)
	).asElement();
	if (link === null) {
		throw new Error('Language suggestion link is not found');
	}
	await clickElement(link, 'language suggestion link');
};
