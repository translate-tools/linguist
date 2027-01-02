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
	applyLanguageSuggestion,
	hasLanguageSuggestion,
	openActionPopup,
	readTextTranslatorLanguageLabels,
	typeTextForTranslation,
	waitForPopupTabs,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'text-translator-language-suggestion';

const SPECIAL_PAGE_URL = 'chrome://version';

const INPUT_TEXT = 'Die Katze schläft auf dem Sofa.';

describe('Text translator', () => {
	test('suggests detected text language and applies it', async () => {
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
						`Has suggestion: ${String(await hasLanguageSuggestion(popupPage))}`,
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

			await typeTextForTranslation(popup, INPUT_TEXT);

			// Detected language suggestion appears next to the result
			await vi.waitUntil(
				async () => (await hasLanguageSuggestion(popup)) ? true : undefined,
				{ timeout: 30_000, interval: 250 },
			);
			await holdKeyFrame(500);

			await applyLanguageSuggestion(popup);
			await vi.waitUntil(
				async () =>
					(await readTextTranslatorLanguageLabels(popup)).join('|') ===
					'German|English',
				{ timeout: 10_000, interval: 100 },
			);
			expect(await readTextTranslatorLanguageLabels(popup)).toEqual([
				'German',
				'English',
			]);
			await vi.waitUntil(
				async () => !(await hasLanguageSuggestion(popup)),
				{ timeout: 5_000, interval: 100 },
			);
			expect(await hasLanguageSuggestion(popup)).toBe(false);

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
