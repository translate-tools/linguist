// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Browser, Extension, Page, Target } from 'puppeteer';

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
	await popup.waitForFunction(
		() => document.querySelector('.PageTranslator-TranslateButton') !== null,
		{ timeout: 20_000 },
	);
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
	const buttonHandle = await popup.waitForFunction(
		() => document.querySelector('.PageTranslator-TranslateButton'),
		{ timeout: 10_000 },
	);

	const button = buttonHandle.asElement();
	if (button === null) {
		throw new Error('Could not find the "Translate page" button in the popup.');
	}
	await clickElement(button, '"Translate page" button');
};
