// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E vitest

import type { Page } from 'puppeteer';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

import { writeFailureArtifacts } from '../../helpers/artifacts';
import {
	closeBrowserForTest,
	ensureExtensionBuild,
	launchBrowser,
	resolveExtensionPath,
} from '../../helpers/browser';
import { ExtensionLogCollector } from '../../helpers/logs';
import {
	clickSwapLanguages,
	openActionPopup,
	readTextTranslatorInput,
	readTextTranslatorLanguageLabels,
	readTextTranslatorResult,
	selectLanguageInPanel,
	typeTextForTranslation,
	waitForPopupTabs,
	waitForTextTranslationResult,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'text-translator-swap-languages';

const SPECIAL_PAGE_URL = 'chrome://version';

const INPUT_TEXT = 'Die Katze schläft auf dem Sofa.';

const TRANSLATION_ERROR_TEXT_PATTERN = /^\[(?:Error|Unknown error)/i;

describe('Text translator', () => {
	test('swaps languages and translates the previous result back', async () => {
		const extensionPath = resolveExtensionPath();
		await ensureExtensionBuild(extensionPath);

		const browser = await launchBrowser();
		const collector = new ExtensionLogCollector();
		let extensionId: string | null = null;

		onTestFinished(() =>
			closeBrowserForTest(browser, () =>
				[
					`Extension ID: ${extensionId ?? '<extension was not installed>'}`,
					`Test page: ${SPECIAL_PAGE_URL}`,
					'Collected extension logs:',
					collector.format(),
				].join('\n'),
			),
		);

		let testPage: Page | null = null;
		let popupPage: Page | null = null;

		const collectDiagnostics = async () => {
			const sections: string[] = [
				`Collected extension logs:\n${collector.format()}`,
				`Browser targets: ${browser
					.targets()
					.map((target) => `${target.type()} ${target.url()}`)
					.join('; ')}`,
			];

			if (popupPage !== null) {
				try {
					sections.push(
						`Language labels: ${JSON.stringify(
							await readTextTranslatorLanguageLabels(popupPage),
						)}`,
					);
					sections.push(
						`Input: ${await readTextTranslatorInput(popupPage)}`,
					);
					sections.push(
						`Result: ${await readTextTranslatorResult(popupPage)}`,
					);
				} catch (error) {
					sections.push(`Failed to read popup state: ${String(error)}`);
				}
			}

			return sections.join('\n');
		};

		try {
			const { extension } = await installTestExtension(
				browser,
				extensionPath,
				collector,
			);
			extensionId = extension.id;

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await page.goto(SPECIAL_PAGE_URL, { waitUntil: 'load' });
			await page.bringToFront();

			const popup = await openActionPopup(browser, extension, page);
			popupPage = popup;
			collector.attachPage(popup, 'popup');
			await recordPageVideo(popup, { name: ARTIFACT_NAME, fileName: 'popup.mp4' });
			await waitForPopupTabs(popup);

			// Swap is disabled with auto-detect, so choose the source language first
			await selectLanguageInPanel(popup, '.TextTranslator', 'from', 'German');
			await vi.waitUntil(
				async () =>
					(await readTextTranslatorLanguageLabels(popup)).join('|') ===
					'German|English',
				{ timeout: 10_000, interval: 100 },
			);

			await typeTextForTranslation(popup, INPUT_TEXT);
			const translated = await waitForTextTranslationResult(popup, INPUT_TEXT);
			expect(translated).not.toBe(INPUT_TEXT);
			await holdKeyFrame(500);

			await clickSwapLanguages(popup);
			await vi.waitUntil(
				async () =>
					(await readTextTranslatorLanguageLabels(popup)).join('|') ===
					'English|German',
				{ timeout: 10_000, interval: 100 },
			);

			// The translation becomes the new input text
			await vi.waitUntil(
				async () => (await readTextTranslatorInput(popup)) === translated,
				{ timeout: 10_000, interval: 100 },
			);
			expect(await readTextTranslatorLanguageLabels(popup)).toEqual([
				'English',
				'German',
			]);
			expect(await readTextTranslatorInput(popup)).toBe(translated);

			// Previous result is translated back to the original language
			const translatedBack = await vi.waitUntil(
				async () => {
					const result = await readTextTranslatorResult(popup);
					if (TRANSLATION_ERROR_TEXT_PATTERN.test(result)) {
						throw new Error(`Translation failed: ${result}`);
					}
					if (result === '' || result === '...' || result === translated) {
						return undefined;
					}
					return result;
				},
				{ timeout: 30_000, interval: 250 },
			);
			console.log(
				`Swapped: "${translated}" -> "${translatedBack}"`,
			);
			expect(translatedBack).not.toBe(translated);

			await holdKeyFrame(1_000);
		} catch (error) {
			const diagnostics = await collectDiagnostics();
			await writeFailureArtifacts({
				name: ARTIFACT_NAME,
				logsText: diagnostics,
				pages: { popup: popupPage, page: testPage },
			});
			if (error instanceof Error) {
				error.message = `${error.message}\n\n${diagnostics}`;
			}
			throw error;
		}
	});
});
