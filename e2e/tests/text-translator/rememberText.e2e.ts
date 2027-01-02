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
	closeActionPopup,
	openActionPopup,
	readTextTranslatorInput,
	readTextTranslatorResult,
	typeTextForTranslation,
	waitForPopupTabs,
	waitForTextTranslationResult,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'text-translator-remember-text';

// Special page: only the text translator tab is available
const SPECIAL_PAGE_URL = 'chrome://version';

const INPUT_TEXT = 'Die Katze schläft auf dem Sofa.';

describe('Text translator', () => {
	test('remembers translated text when the popup is reopened', async () => {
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
						`Text translator input: ${await readTextTranslatorInput(popupPage)}`,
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

			await typeTextForTranslation(popup, INPUT_TEXT);
			const translated = await waitForTextTranslationResult(popup, INPUT_TEXT);
			expect(translated).not.toBe(INPUT_TEXT);

			// Keep the state on screen(s): also lets the popup persist the text
			await holdKeyFrame(1_000);

			await closeActionPopup(popup);
			popupPage = null;
			await vi.waitUntil(
				() =>
					!browser
						.targets()
						.some((target) => target.url().endsWith('/pages/popup/popup.html')),
				{ timeout: 5_000, interval: 100 },
			);

			const reopened = await openActionPopup(browser, extension, page);
			popupPage = reopened;
			collector.attachPage(reopened, 'popup');
			await waitForPopupTabs(reopened);

			await vi.waitUntil(
				async () => (await readTextTranslatorInput(reopened)) === INPUT_TEXT,
				{ timeout: 10_000, interval: 100 },
			);
			expect(await readTextTranslatorInput(reopened)).toBe(INPUT_TEXT);
			expect(await readTextTranslatorResult(reopened)).toBe(translated);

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
