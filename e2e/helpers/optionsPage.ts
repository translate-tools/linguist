// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Extension, Page } from 'puppeteer';

import { clickElement } from './click';
import { waitFor } from './wait';

export const TRANSLATOR_MODULE_OPTION_TITLE = 'Translation module';

export const BERGAMOT_TRANSLATOR = {
	id: 'BergamotTranslator',
	label: 'Bergamot - Offline translator',
} as const;

export type TranslatorOption = {
	id: string;
	label: string;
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
	const optionsUrl = `chrome-extension://${extension.id}/pages/options/options.html`;
	await optionsPage.goto(optionsUrl, { waitUntil: 'domcontentloaded' });

	await optionsPage.waitForFunction(
		() => document.querySelectorAll('.OptionsPage-OptionTitle').length > 0,
		{ timeout: 30_000 },
	);

	const findSelectTrigger = () =>
		optionsPage.evaluateHandle((title: string) => {
			const titles = Array.from(
				document.querySelectorAll('.OptionsPage-OptionTitle'),
			);
			const titleElement = titles.find(
				(element) => (element.textContent ?? '').trim() === title,
			);
			const section = titleElement?.closest('.OptionsPage-OptionSection');
			return section?.querySelector('button[role="listbox"]') ?? null;
		}, TRANSLATOR_MODULE_OPTION_TITLE);

	const openSelect = async () => {
		const triggerHandle = await findSelectTrigger();
		const trigger = triggerHandle.asElement();
		if (trigger === null) {
			throw new Error(
				`Could not find the "${TRANSLATOR_MODULE_OPTION_TITLE}" select on the options page.`,
			);
		}
		await clickElement(
			trigger,
			`"${TRANSLATOR_MODULE_OPTION_TITLE}" select trigger`,
		);
	};

	const waitForMenuOption = () =>
		optionsPage.waitForFunction(
			(label: string) =>
				Array.from(document.querySelectorAll('[role="option"]')).find(
					(element) => (element.textContent ?? '').trim() === label,
				) ?? null,
			{ timeout: 10_000 },
			translator.label,
		);

	const clickLiveMenuOption = async () => {
		await optionsPage.evaluate((label: string) => {
			const liveOption = Array.from(
				document.querySelectorAll('[role="option"]'),
			).find((element) => (element.textContent ?? '').trim() === label);
			if (!liveOption) {
				throw new Error(`Option "${label}" is not present in the DOM`);
			}

			// Menu picks the item under cursor, so hover it first
			liveOption.dispatchEvent(
				new MouseEvent('mouseover', {
					bubbles: true,
					cancelable: true,
					view: window,
				}),
			);
			liveOption.dispatchEvent(
				new MouseEvent('mousemove', {
					bubbles: true,
					cancelable: true,
					view: window,
				}),
			);
		}, translator.label);

		await new Promise((resolve) => setTimeout(resolve, 50));

		await optionsPage.evaluate((label: string) => {
			const liveOption = Array.from(
				document.querySelectorAll('[role="option"]'),
			).find((element) => (element.textContent ?? '').trim() === label);
			if (!liveOption) {
				throw new Error(`Option "${label}" is not present in the DOM`);
			}
			(liveOption as HTMLElement).click();
		}, translator.label);
	};

	const waitForTriggerLabel = (timeout: number) =>
		optionsPage.waitForFunction(
			(label: string) =>
				Array.from(document.querySelectorAll('button[role="listbox"]')).some(
					(element) => element.getAttribute('aria-label') === label,
				),
			{ timeout },
			translator.label,
		);

	await openSelect();

	const optionHandle = await waitForMenuOption();
	const option = optionHandle.asElement();
	if (option === null) {
		throw new Error(`Could not find the "${translator.label}" option.`);
	}
	await clickElement(option, `"${translator.label}" option`);

	try {
		await waitForTriggerLabel(5_000);
	} catch (error) {
		console.warn(
			`Selecting option "${translator.label}" did not change the select value ` +
				`(${String(error)}); retrying with a live DOM lookup.`,
		);

		const hasOpenOption = await optionsPage.evaluate(
			(label: string) =>
				Array.from(document.querySelectorAll('[role="option"]')).some(
					(element) => (element.textContent ?? '').trim() === label,
				),
			translator.label,
		);

		if (!hasOpenOption) {
			await openSelect();
			await waitForMenuOption();
		}

		await clickLiveMenuOption();
		await waitForTriggerLabel(10_000);
	}

	const saveButtonHandle = await optionsPage.waitForFunction(
		() =>
			Array.from(document.querySelectorAll('button')).find(
				(element) => (element.textContent ?? '').trim() === 'Save changes',
			) ?? null,
		{ timeout: 10_000 },
	);

	const saveButton = saveButtonHandle.asElement();
	if (saveButton === null) {
		throw new Error('Could not find the "Save changes" button.');
	}
	await clickElement(saveButton, '"Save changes" button');

	await waitFor(
		() =>
			optionsPage.evaluate(async (translatorId: string) => {
				const extensionGlobal = globalThis as unknown as {
					chrome?: {
						storage?: {
							local?: {
								get(key: string): Promise<Record<string, unknown>>;
							};
						};
					};
				};

				const stored = await extensionGlobal.chrome?.storage?.local?.get(
					'appConfig',
				);
				const config = stored?.['appConfig'] as
					| { translatorModule?: string }
					| undefined;
				return config?.translatorModule === translatorId;
			}, translator.id),
		{
			timeout: 15_000,
			description: `config translatorModule to be saved as "${translator.id}"`,
		},
	);
};
