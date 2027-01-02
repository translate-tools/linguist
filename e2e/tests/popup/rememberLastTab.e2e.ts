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
	waitForContentScriptReady,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import { resolveOptionsPageUrl } from '../../helpers/optionsPage';
import {
	closeActionPopup,
	openActionPopup,
	POPUP_TAB_LABELS,
	readPopupTabs,
	switchPopupTab,
	waitForPopupTabs,
} from '../../helpers/popupPage';
import { installTestExtension } from '../../helpers/session';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'popup-remember-last-tab';

describe('Popup', () => {
	test('opens on the last used tab after reopening', async () => {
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
						`Popup tabs: ${JSON.stringify(await readPopupTabs(popupPage))}`,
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
			await waitForContentScriptReady(setupPage, page.url());
			await setupPage.close();
			optionsPage = null;
			await page.bringToFront();

			const popup = await openActionPopup(browser, extension, page);
			popupPage = popup;
			collector.attachPage(popup, 'popup');
			await recordPageVideo(popup, { name: ARTIFACT_NAME, fileName: 'popup.mp4' });
			await waitForPopupTabs(popup);

			await vi.waitUntil(
				async () => {
					const tabs = await readPopupTabs(popup);
					if (tabs.length !== 2) return undefined;
					if (!tabs.some((tab) => tab.active)) return undefined;
					return tabs;
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect((await readPopupTabs(popup)).find((tab) => tab.active)?.label).toBe(
				POPUP_TAB_LABELS.translatePage,
			);

			await switchPopupTab(popup, POPUP_TAB_LABELS.translateText);
			await vi.waitUntil(
				async () =>
					(await readPopupTabs(popup)).find((tab) => tab.active)?.label ===
					POPUP_TAB_LABELS.translateText,
				{ timeout: 5_000, interval: 100 },
			);
			await holdKeyFrame(500);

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
				async () =>
					(await readPopupTabs(reopened)).find((tab) => tab.active)?.label ===
					POPUP_TAB_LABELS.translateText,
				{ timeout: 10_000, interval: 100 },
			);
			const tabsAfterReopen = await readPopupTabs(reopened);
			expect(tabsAfterReopen.map((tab) => tab.label)).toEqual([
				POPUP_TAB_LABELS.translatePage,
				POPUP_TAB_LABELS.translateText,
			]);
			expect(tabsAfterReopen.find((tab) => tab.active)?.label).toBe(
				POPUP_TAB_LABELS.translateText,
			);

			await holdKeyFrame(500);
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
