// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Browser, Extension, Page, Target } from 'puppeteer';
import { vi } from 'vitest';

import { clickElement } from './click';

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
 * Reads the selected source and target language of the Page Translator tab.
 * Scoped to `.PageTranslator` because the popup renders hidden tabs too.
 */
export const readPageTranslatorLanguageLabels = async (
	popup: Page,
): Promise<string[]> =>
	popup.evaluate(() =>
		Array.from(
			document.querySelectorAll(
				'.PageTranslator .LanguagePanel-Select button[role="listbox"]',
			),
		).map((element) => element.getAttribute('aria-label') ?? ''),
	);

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
	await popup.waitForFunction(
		() => document.querySelectorAll('.TabsMenu-Tab').length > 0,
		{ timeout: 15_000 },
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
 * Fails fast when the translator reports an error in the result area.
 */
export const waitForTextTranslationResult = (popup: Page, inputText: string) =>
	vi.waitUntil(
		async () => {
			const result = await readTextTranslatorResult(popup);
			if (TRANSLATION_ERROR_TEXT_PATTERN.test(result)) {
				throw new Error(`Translation failed: ${result}`);
			}
			if (result === '' || result === '...' || result === inputText) {
				return undefined;
			}
			if (result === TEXT_TRANSLATOR_RESULT_PLACEHOLDER) return undefined;
			return result;
		},
		{ timeout: 30_000, interval: 250 },
	);
