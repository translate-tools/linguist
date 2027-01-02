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
	selectTextWithMouse,
	waitForContentScriptReady,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import { resolveOptionsPageUrl } from '../../helpers/optionsPage';
import {
	clickTranslatePageButton,
	closeActionPopup,
	openActionPopup,
	PAGE_TRANSLATOR_ACTION_LABELS,
	readPageTranslatorActionLabel,
	waitForPopupReady,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { PageDomProbe } from '../../helpers/shadowDom';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'select-translator-disabled-while-translated';

const TEXT_TRANSLATOR_CLASS = 'TextTranslator';
const TRANSLATE_BUTTON_CLASS = 'TextTranslatorPopup-TranslateButton';

// Translated German text should contain common English words
const ENGLISH_TEXT_PATTERN = /\b(the|and|with|for|from|in|on|to|of|is|are)\b/i;

describe('Select translator', () => {
	test('is disabled while the page is translated and works after revert', async () => {
		const extensionPath = resolveExtensionPath();
		await ensureExtensionBuild(extensionPath);

		const fixtureServer = await startFixtureServer();
		onTestFinished(() => fixtureServer.close());
		const pageUrl = `${fixtureServer.url}textSelectionPage.html`;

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

			if (popupPage !== null) {
				try {
					sections.push(
						`Popup action label: ${await readPageTranslatorActionLabel(popupPage)}`,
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
			optionsPage = setupPage;
			collector.attachPage(setupPage, 'options');
			await setupPage.goto(resolveOptionsPageUrl(extension), {
				waitUntil: 'domcontentloaded',
			});

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await recordPageVideo(page, { name: ARTIFACT_NAME, fileName: 'page.mp4' });
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);

			const originalPageText = await readPageText(page);
			const originalSnippet = originalPageText.trim().slice(0, 40);
			expect(originalSnippet.length).toBeGreaterThan(0);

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

			await vi.waitUntil(
				async () => {
					const text = await readPageText(page);
					if (text.includes(originalSnippet)) return undefined;
					if (!ENGLISH_TEXT_PATTERN.test(text)) return undefined;
					return text;
				},
				{ timeout: 30_000, interval: 250 },
			);

			// Close the popup, keep the translated page and select its text
			await closeActionPopup(popup);
			popupPage = null;
			await page.bringToFront();

			const probe = new PageDomProbe(page);
			onTestFinished(() => probe.dispose());

			const selectionWhileTranslated = await selectTextWithMouse(
				page,
				'#selection-target',
			);
			expect(selectionWhileTranslated.trim().length).toBeGreaterThan(0);

			// Negative assertion: while the page is translated, no translate UI
			// appears for a newly selected text (deliberate observation window)
			const observationDeadline = Date.now() + 1_500;
			let observedNodes = 0;
			while (Date.now() < observationDeadline) {
				observedNodes += (
					await probe.findNodes(
						(node) =>
							(node.attributes.class ?? '').includes(TEXT_TRANSLATOR_CLASS) ||
							(node.attributes.class ?? '').includes(TRANSLATE_BUTTON_CLASS),
					)
				).length;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(observedNodes).toBe(0);

			// Revert the page translation: selection translation works again
			const revertPopup = await openActionPopup(browser, extension, page);
			popupPage = revertPopup;
			collector.attachPage(revertPopup, 'popup');
			await waitForPopupReady(revertPopup);
			await vi.waitUntil(
				async () =>
					(await readPageTranslatorActionLabel(revertPopup)) ===
					PAGE_TRANSLATOR_ACTION_LABELS.showOriginal,
				{ timeout: 10_000, interval: 100 },
			);
			await clickTranslatePageButton(revertPopup);
			await vi.waitUntil(
				async () => (await readPageText(page)).includes(originalSnippet),
				{ timeout: 20_000, interval: 250 },
			);
			expect(await readPageText(page)).toContain(originalSnippet);
			await closeActionPopup(revertPopup);
			popupPage = null;
			await page.bringToFront();

			const selectionAfterRevert = await selectTextWithMouse(
				page,
				'#selection-target',
			);
			expect(selectionAfterRevert.trim().length).toBeGreaterThan(0);
			await vi.waitUntil(
				async () =>
					(
						await probe.findNodes((node) =>
							(node.attributes.class ?? '').includes(TRANSLATE_BUTTON_CLASS),
						)
					)[0],
				{ timeout: 5_000, interval: 100 },
			);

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