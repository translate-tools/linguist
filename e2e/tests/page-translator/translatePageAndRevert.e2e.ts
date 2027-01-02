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
	readPageText,
	waitForContentScriptReady,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import {
	clickTranslatePageButton,
	openActionPopup,
	PAGE_TRANSLATOR_ACTION_LABELS,
	readPageTranslatorActionLabel,
	readPageTranslatorCounters,
	readPageTranslatorLanguageLabels,
	waitForPopupReady,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'page-translator-translate-and-revert';

// Translated German text should contain common English words
const ENGLISH_TEXT_PATTERN = /\b(the|and|with|for|from|in|on|to|of|is|are)\b/i;

describe('Page translator', () => {
	test('translates the page and reverts it with "Show original"', async () => {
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
						`Popup language labels: ${JSON.stringify(
							await readPageTranslatorLanguageLabels(popupPage),
						)}`,
					);
					sections.push(
						`Popup action label: ${await readPageTranslatorActionLabel(popupPage)}`,
					);
					sections.push(
						`Popup counters: ${JSON.stringify(
							await readPageTranslatorCounters(popupPage),
						)}`,
					);
				} catch (error) {
					sections.push(`Failed to read popup state: ${String(error)}`);
				}
			}

			if (testPage !== null) {
				try {
					sections.push(`Page text: ${await readPageText(testPage)}`);
				} catch (error) {
					sections.push(`Failed to read page text: ${String(error)}`);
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

			const originalPageText = await readPageText(page);
			const originalSnippet = originalPageText.trim().slice(0, 60);
			expect(originalSnippet.length).toBeGreaterThan(0);

			await waitForContentScriptReady(setupPage, page.url());
			await setupPage.close();
			await page.bringToFront();

			const popup = await openActionPopup(browser, extension, page);
			popupPage = popup;
			collector.attachPage(popup, 'popup');
			await recordPageVideo(popup, { name: ARTIFACT_NAME, fileName: 'popup.mp4' });
			await waitForPopupReady(popup);

			const languageLabels = await vi.waitUntil(
				async () => {
					const labels = await readPageTranslatorLanguageLabels(popup);
					return labels.length === 2 ? labels : undefined;
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect(languageLabels).toEqual(['German', 'English']);

			await clickTranslatePageButton(popup);

			const translatedPageText = await vi.waitUntil(
				async () => {
					const text = await readPageText(page);
					if (text.includes(originalSnippet)) return undefined;
					if (!ENGLISH_TEXT_PATTERN.test(text)) return undefined;
					return text;
				},
				{ timeout: 30_000, interval: 250 },
			);
			expect(translatedPageText).not.toContain(originalSnippet);
			expect(translatedPageText).toMatch(ENGLISH_TEXT_PATTERN);

			const counters = await vi.waitUntil(
				async () => {
					const value = await readPageTranslatorCounters(popup);
					if ((value['Translated'] ?? 0) > 0 && (value['Pending'] ?? 0) === 0) {
						return value;
					}
					return undefined;
				},
				{ timeout: 20_000, interval: 250 },
			);
			expect(counters['Errors'] ?? 0).toBe(0);

			await vi.waitUntil(
				async () =>
					(await readPageTranslatorActionLabel(popup)) ===
					PAGE_TRANSLATOR_ACTION_LABELS.showOriginal,
				{ timeout: 10_000, interval: 100 },
			);

			// Keep the translated page and popup counters on screen for the recording
			await holdKeyFrame(1_000);

			// Revert back to the original page
			await clickTranslatePageButton(popup);

			await vi.waitUntil(
				async () => (await readPageText(page)).includes(originalSnippet),
				{ timeout: 20_000, interval: 250 },
			);
			expect(await readPageText(page)).toContain(originalSnippet);

			await vi.waitUntil(
				async () =>
					(await readPageTranslatorActionLabel(popup)) ===
					PAGE_TRANSLATOR_ACTION_LABELS.translate,
				{ timeout: 10_000, interval: 100 },
			);

			// Keep the restored page state on screen for the recording
			await holdKeyFrame(300);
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