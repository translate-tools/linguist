// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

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
	BERGAMOT_TRANSLATOR,
	configureTranslatorInOptions,
} from '../../helpers/optionsPage';
import {
	clickTranslatePageButton,
	openActionPopup,
	readPageTranslatorCounters,
	readPageTranslatorLanguageLabels,
	waitForPopupReady,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

// Issue #623: Chromium Bergamot translation exceeds the runtime message limit
const OVERSIZED_MESSAGE_PATTERN = /exceeded maximum allowed size of 64\s*MiB/i;

// The first run downloads the German -> English Bergamot model (~23 MB)
const MODEL_DOWNLOAD_TIMEOUT_MS = 240_000;

const ARTIFACT_NAME = 'page-translator-bergamot-error';

describe('Page translator', () => {
	test('reproduces #623: Bergamot error and untranslated page', async () => {
		const extensionPath = resolveExtensionPath();
		await ensureExtensionBuild(extensionPath);

		const fixtureServer = await startFixtureServer();
		onTestFinished(() => fixtureServer.close());

		const pageUrl =
			process.env.E2E_PAGE_URL ?? `${fixtureServer.url}germanPage.html`;

		const browser = await launchBrowser();
		const collector = new ExtensionLogCollector();
		let extensionId: string | null = null;

		onTestFinished(() =>
			closeBrowserForTest(browser, () =>
				[
					`Extension ID: ${extensionId ?? '<extension was not installed>'}`,
					`Test page: ${pageUrl}`,
					`Popup URL: chrome-extension://${
						extensionId ?? '<extension was not installed>'
					}/pages/popup/popup.html`,
					'Service worker console (where the 64 MiB error is logged):',
					'  chrome://extensions -> Developer mode -> this extension -> ' +
						'"service worker" inspect link',
					'Collected extension logs:',
					collector.format(),
				].join('\n'),
			),
		);

		let optionsPage: Page | null = null;
		let testPage: Page | null = null;
		let popupPage: Page | null = null;

		const collectDiagnostics = async () => {
			const sections: string[] = [];

			sections.push(`Collected extension logs:\n${collector.format()}`);
			sections.push(
				`Browser targets: ${browser
					.targets()
					.map((target) => `${target.type()} ${target.url()}`)
					.join('; ')}`,
			);

			if (popupPage !== null) {
				try {
					sections.push(
						`Popup language labels: ${JSON.stringify(
							await readPageTranslatorLanguageLabels(popupPage),
						)}`,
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
					const text = await readPageText(testPage);
					sections.push(`Page text length: ${text.length}`);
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

			const setupPage = await browser.newPage();
			optionsPage = setupPage;
			collector.attachPage(setupPage, 'options');
			const optionsRecording = await recordPageVideo(setupPage, {
				name: ARTIFACT_NAME,
				fileName: 'options.mp4',
			});
			await configureTranslatorInOptions(setupPage, extension, BERGAMOT_TRANSLATOR);

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await recordPageVideo(page, { name: ARTIFACT_NAME, fileName: 'page.mp4' });
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);
			await waitForContentScriptReady(setupPage, page.url());

			// Flush the options page recording before closing the page
			await optionsRecording?.stop();
			await setupPage.close();
			optionsPage = null;
			await page.bringToFront();

			const originalPageText = await readPageText(page);

			const openedPopup = await openActionPopup(browser, extension, page);
			popupPage = openedPopup;
			collector.attachPage(openedPopup, 'popup');
			await recordPageVideo(openedPopup, {
				name: ARTIFACT_NAME,
				fileName: 'popup.mp4',
			});
			await waitForPopupReady(openedPopup);

			const languageLabels = await readPageTranslatorLanguageLabels(openedPopup);
			expect(languageLabels).toEqual(['German', 'English']);

			// Keep the popup with language labels on screen for the recording
			await holdKeyFrame(500);

			await clickTranslatePageButton(openedPopup);

			const errorEntry = await vi.waitUntil(
				() => {
					const entry = collector.findEntry((candidate) =>
						OVERSIZED_MESSAGE_PATTERN.test(candidate.text),
					);
					if (entry !== null) return entry;

					const modelFetchFailure = collector.findEntry((candidate) =>
						/(Could not fetch .* model|No model for '|bergamot\.s3\.amazonaws\.com)/i.test(
							candidate.text,
						),
					);
					if (modelFetchFailure !== null) {
						throw new Error(
							'Model loading failed before the messaging error appeared.',
						);
					}

					return undefined;
				},
				{ timeout: MODEL_DOWNLOAD_TIMEOUT_MS, interval: 250 },
			);

			console.log(
				`Captured oversized message error in "${errorEntry.source}" (${errorEntry.kind}):\n` +
					errorEntry.text,
			);
			console.log(`Captured extension logs:\n${collector.format()}`);

			expect(errorEntry.text).toMatch(OVERSIZED_MESSAGE_PATTERN);
			expect(errorEntry.text).toMatch(/64\s*MiB/);

			const counters = await vi.waitUntil(
				async () => {
					const value = await readPageTranslatorCounters(openedPopup);
					return (value['Pending'] ?? 0) > 0 ? value : undefined;
				},
				{ timeout: 15_000, interval: 100 },
			);

			expect(counters['Translated'] ?? 0).toBe(0);
			expect(counters['Pending'] ?? 0).toBeGreaterThan(0);

			const pageTextAfter = await readPageText(page);
			const originalSnippet = originalPageText.trim().slice(0, 60);
			expect(pageTextAfter).toContain(originalSnippet);

			// Keep the error state (counters, untranslated page) on screen for video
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

