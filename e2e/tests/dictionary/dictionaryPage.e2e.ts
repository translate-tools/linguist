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
	clickDictionaryButton,
	openActionPopup,
	readDictionaryButtonTitle,
	typeTextForTranslation,
	waitForPopupTabs,
	waitForTextTranslationResult,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'dictionary-page';

const SPECIAL_PAGE_URL = 'chrome://version';

const INPUT_TEXT = 'Die Katze schläft auf dem Sofa.';

describe('Dictionary page', () => {
	test('shows a translation added from the popup text translator', async () => {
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
		let dictionaryPage: Page | null = null;

		const collectDiagnostics = async () => {
			const sections: string[] = [
				`Collected extension logs:\n${collector.format()}`,
				`Browser targets: ${browser
					.targets()
					.map((target) => `${target.type()} ${target.url()}`)
					.join('; ')}`,
			];

			if (dictionaryPage !== null) {
				try {
					sections.push(
						`Dictionary page text: ${await dictionaryPage.evaluate(() => document.body.innerText)}`,
					);
				} catch (error) {
					sections.push(`Failed to read dictionary page text: ${String(error)}`);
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

			await typeTextForTranslation(popup, INPUT_TEXT);
			const translated = await waitForTextTranslationResult(popup, INPUT_TEXT);
			expect(translated).not.toBe(INPUT_TEXT);

			await vi.waitUntil(
				async () => (await readDictionaryButtonTitle(popup)) === 'Add to dictionary',
				{ timeout: 5_000, interval: 100 },
			);
			await clickDictionaryButton(popup);
			await vi.waitUntil(
				async () =>
					(await readDictionaryButtonTitle(popup)) === 'Delete from dictionary',
				{ timeout: 5_000, interval: 100 },
			);
			expect(await readDictionaryButtonTitle(popup)).toBe(
				'Delete from dictionary',
			);
			await holdKeyFrame(500);

			const openedDictionaryPage = await browser.newPage();
			dictionaryPage = openedDictionaryPage;
			collector.attachPage(openedDictionaryPage, 'dictionary');
			await recordPageVideo(openedDictionaryPage, {
				name: ARTIFACT_NAME,
				fileName: 'dictionary.mp4',
			});
			await openedDictionaryPage.goto(
				`chrome-extension://${extension.id}/pages/dictionary/dictionary.html`,
				{ waitUntil: 'domcontentloaded' },
			);

			await vi.waitUntil(
				async () => {
					try {
						return await openedDictionaryPage.evaluate(
							(params: { originalText: string; translatedText: string }) => {
								const text = document.body.innerText;
								return (
									text.includes(params.originalText) &&
									text.includes(params.translatedText)
								);
							},
							{ originalText: INPUT_TEXT, translatedText: translated },
						);
					} catch {
						return false;
					}
				},
				{ timeout: 15_000, interval: 250 },
			);

			const dictionaryText = await openedDictionaryPage.evaluate(
				() => document.body.innerText,
			);
			expect(dictionaryText).toContain(INPUT_TEXT);
			expect(dictionaryText).toContain(translated);

			await holdKeyFrame(1_000);
		} catch (error) {
			const diagnostics = await collectDiagnostics();
			await writeFailureArtifacts({
				name: ARTIFACT_NAME,
				logsText: diagnostics,
				pages: { popup: popupPage, page: testPage, dictionary: dictionaryPage },
			});
			if (error instanceof Error) {
				error.message = `${error.message}\n\n${diagnostics}`;
			}
			throw error;
		}
	});
});
