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
	openOptionsPage,
	saveOptions,
	setSelectOptionByTitle,
	USER_LANGUAGE_OPTION_TITLE,
	waitForStoredAppConfig,
} from '../../helpers/optionsPage';
import {
	openActionPopup,
	readTextTranslatorLanguageLabels,
	typeTextForTranslation,
	waitForPopupTabs,
	waitForTextTranslationResult,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'options-target-language';

const SPECIAL_PAGE_URL = 'chrome://version';

const INPUT_TEXT = 'The cat sleeps on the sofa.';

// English translated to Russian must contain Cyrillic letters
const CYRILLIC_TEXT_PATTERN = /\p{Script=Cyrillic}/u;

describe('Options', () => {
	test('translates into the target language selected in settings', async () => {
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
		let optionsPage: Page | null = null;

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

			const setupPage = await browser.newPage();
			optionsPage = setupPage;
			collector.attachPage(setupPage, 'options');
			await openOptionsPage(setupPage, extension);
			await setSelectOptionByTitle(
				setupPage,
				USER_LANGUAGE_OPTION_TITLE,
				'Russian',
			);
			await saveOptions(setupPage);
			await waitForStoredAppConfig(setupPage, 'language', 'ru');
			await setupPage.close();
			optionsPage = null;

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

			await vi.waitUntil(
				async () =>
					(await readTextTranslatorLanguageLabels(popup)).join('|') ===
					'Auto-detect|Russian',
				{ timeout: 10_000, interval: 100 },
			);
			expect(await readTextTranslatorLanguageLabels(popup)).toEqual([
				'Auto-detect',
				'Russian',
			]);

			await typeTextForTranslation(popup, INPUT_TEXT);
			const translated = await waitForTextTranslationResult(popup, INPUT_TEXT);
			console.log(`Translated: "${INPUT_TEXT}" -> "${translated}"`);
			expect(translated).not.toBe(INPUT_TEXT);
			expect(translated).toMatch(CYRILLIC_TEXT_PATTERN);

			await holdKeyFrame(1_000);
		} catch (error) {
			const diagnostics = await collectDiagnostics();
			await writeFailureArtifacts({
				name: ARTIFACT_NAME,
				logsText: diagnostics,
				pages: { options: optionsPage, popup: popupPage, page: testPage },
			});
			if (error instanceof Error) {
				error.message = `${error.message}\n\n${diagnostics}`;
			}
			throw error;
		}
	});
});
