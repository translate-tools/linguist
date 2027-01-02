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
import {
	readPageText,
	waitForContentScriptReady,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import {
	EXCLUDE_SELECTORS_OPTION_TITLE,
	openOptionsPage,
	saveOptions,
	setTextareaByTitle,
	waitForStoredAppConfig,
} from '../../helpers/optionsPage';
import {
	clickTranslatePageButton,
	openActionPopup,
	waitForPopupReady,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'page-translator-exclude-selectors';

const EXCLUDED_HEADING = 'Lokale Nachrichten und Veranstaltungen';
const TRANSLATED_PARAGRAPH_SNIPPET = 'In diesem Sommer öffnen';

// Translated German text should contain common English words
const ENGLISH_TEXT_PATTERN = /\b(the|and|with|for|from|in|on|to|of|is|are)\b/i;

describe('Page translator', () => {
	test('does not translate elements matching excluded selectors', async () => {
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
		let optionsPage: Page | null = null;

		const collectDiagnostics = async () => {
			const sections: string[] = [
				`Collected extension logs:\n${collector.format()}`,
				`Browser targets: ${browser
					.targets()
					.map((target) => `${target.type()} ${target.url()}`)
					.join('; ')}`,
			];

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
			optionsPage = setupPage;
			collector.attachPage(setupPage, 'options');
			await openOptionsPage(setupPage, extension);
			await setTextareaByTitle(setupPage, EXCLUDE_SELECTORS_OPTION_TITLE, 'h1');
			await saveOptions(setupPage);
			await waitForStoredAppConfig(setupPage, 'pageTranslator.excludeSelectors', [
				'h1',
			]);

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await recordPageVideo(page, { name: ARTIFACT_NAME, fileName: 'page.mp4' });
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);

			const originalPageText = await readPageText(page);
			expect(originalPageText).toContain(EXCLUDED_HEADING);

			await waitForContentScriptReady(setupPage, page.url());
			await setupPage.close();
			optionsPage = null;
			await page.bringToFront();

			const popup = await openActionPopup(browser, extension, page);
			popupPage = popup;
			collector.attachPage(popup, 'popup');
			await recordPageVideo(popup, { name: ARTIFACT_NAME, fileName: 'popup.mp4' });
			await waitForPopupReady(popup);

			await clickTranslatePageButton(popup);

			const translatedPageText = await vi.waitUntil(
				async () => {
					const text = await readPageText(page);
					if (text.includes(TRANSLATED_PARAGRAPH_SNIPPET)) return undefined;
					if (!ENGLISH_TEXT_PATTERN.test(text)) return undefined;
					if (!text.includes(EXCLUDED_HEADING)) return undefined;
					return text;
				},
				{ timeout: 30_000, interval: 250 },
			);
			expect(translatedPageText).toContain(EXCLUDED_HEADING);
			expect(translatedPageText).not.toContain(TRANSLATED_PARAGRAPH_SNIPPET);
			expect(translatedPageText).toMatch(ENGLISH_TEXT_PATTERN);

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
