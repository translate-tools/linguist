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
	openActionPopup,
	POPUP_TAB_LABELS,
	readPopupTabs,
	readTextTranslatorResult,
	typeTextForTranslation,
	waitForPopupTabs,
	waitForTextTranslationResult,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'popup-without-content-script';

// Special pages have no content script, so the page translator is unavailable
const SPECIAL_PAGE_URL = 'chrome://version';

const INPUT_TEXT = 'Die Katze schläft auf dem Sofa.';

describe('Popup', () => {
	test('shows only the text translator tab on a page without content script', async () => {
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
						`Popup tabs: ${JSON.stringify(await readPopupTabs(popupPage))}`,
					);
					sections.push(
						`Text translator result: ${await readTextTranslatorResult(popupPage)}`,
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

			const tabs = await vi.waitUntil(
				async () => {
					const currentTabs = await readPopupTabs(popup);
					if (currentTabs.length === 0) return undefined;
					if (!currentTabs.some((tab) => tab.active)) return undefined;
					return currentTabs;
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect(tabs.map((tab) => tab.label)).toEqual([
				POPUP_TAB_LABELS.translateText,
			]);
			expect(tabs.find((tab) => tab.active)?.label).toBe(
				POPUP_TAB_LABELS.translateText,
			);
			expect(
				await popup.evaluate(
					() => document.querySelectorAll('.PageTranslator').length,
				),
			).toBe(0);

			await typeTextForTranslation(popup, INPUT_TEXT);

			const translated = await waitForTextTranslationResult(popup, INPUT_TEXT);
			console.log(`Translated: "${INPUT_TEXT}" -> "${translated}"`);
			expect(translated).not.toBe(INPUT_TEXT);

			// Keep the translated text on screen long enough to be visible on video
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
