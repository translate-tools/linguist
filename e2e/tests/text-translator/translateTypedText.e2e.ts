// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E vitest bergamot Bergamot

import type { Page } from 'puppeteer';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

import { writeFailureArtifacts } from '../../helpers/artifacts';
import {
	closeBrowserForTest,
	ensureExtensionBuild,
	launchBrowser,
	resolveExtensionPath,
} from '../../helpers/browser';
import {
	waitForContentScriptReady,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import {
	openActionPopup,
	POPUP_TAB_LABELS,
	readPopupTabs,
	readTextTranslatorResult,
	switchPopupTab,
	typeTextForTranslation,
	waitForPopupTabs,
	waitForTextTranslationResult,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'text-translator-typed-text';

const INPUT_TEXT = 'Die Katze schläft auf dem Sofa.';

describe('Text translator', () => {
	test('translates text typed in the popup text tab', async () => {
		const extensionPath = resolveExtensionPath();
		await ensureExtensionBuild(extensionPath);

		const fixtureServer = await startFixtureServer();
		onTestFinished(() => fixtureServer.close());

		const pageUrl = `${fixtureServer.url}germanPage.html`;

		const browser = await launchBrowser();
		const collector = new ExtensionLogCollector();
		let extensionId: string | null = null;

		onTestFinished(() =>
			closeBrowserForTest(browser, () =>
				[
					`Extension ID: ${extensionId ?? '<extension was not installed>'}`,
					`Test page: ${pageUrl}`,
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

			if (testPage !== null) {
				try {
					sections.push(`Page URL: ${testPage.url()}`);
				} catch (error) {
					sections.push(`Failed to read page URL: ${String(error)}`);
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

			// The popup shows the "Page translation" tab only when the content
			// script responds to ping, so wait for it from an extension page first
			const setupPage = await browser.newPage();
			collector.attachPage(setupPage, 'options');
			await setupPage.goto(
				`chrome-extension://${extension.id}/pages/options/options.html`,
				{ waitUntil: 'domcontentloaded' },
			);

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await recordPageVideo(page, { name: ARTIFACT_NAME, fileName: 'page.mp4' });
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);
			await waitForContentScriptReady(setupPage, page.url());

			await setupPage.close();
			await page.bringToFront();

			const popup = await openActionPopup(browser, extension, page);
			popupPage = popup;
			collector.attachPage(popup, 'popup');
			await recordPageVideo(popup, { name: ARTIFACT_NAME, fileName: 'popup.mp4' });
			await waitForPopupTabs(popup);

			const tabs = await vi.waitUntil(
				async () => {
					const currentTabs = await readPopupTabs(popup);
					if (currentTabs.length !== 2) return undefined;
					if (!currentTabs.some((tab) => tab.active)) return undefined;
					return currentTabs;
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect(tabs.map((tab) => tab.label)).toEqual([
				POPUP_TAB_LABELS.translatePage,
				POPUP_TAB_LABELS.translateText,
			]);
			expect(tabs.find((tab) => tab.active)?.label).toBe(
				POPUP_TAB_LABELS.translatePage,
			);

			await switchPopupTab(popup, POPUP_TAB_LABELS.translateText);
			await vi.waitUntil(
				async () =>
					(await readPopupTabs(popup)).find((tab) => tab.active)?.label ===
					POPUP_TAB_LABELS.translateText,
				{ timeout: 5_000, interval: 100 },
			);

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
