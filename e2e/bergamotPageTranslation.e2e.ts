// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from 'puppeteer';
import { describe, expect, onTestFinished, test } from 'vitest';

import {
	attachExtensionLogs,
	clickTranslatePage,
	configureBergamotTranslator,
	ensureExtensionBuild,
	ExtensionLogCollector,
	launchBrowser,
	type LogEntry,
	openPopupForPage,
	OVERSIZED_MESSAGE_PATTERN,
	readPageText,
	readPopupCounters,
	readPopupLanguageLabels,
	resolveExtensionPath,
	waitForContentScriptReady,
	waitForContentScriptRealm,
	waitForOversizedMessageError,
	waitForPopupReady,
	waitForUserToContinue,
} from './helpers/extension';
import { startFixtureServer } from './helpers/staticServer';
import { waitFor } from './helpers/wait';

const artifactsDirectory = fileURLToPath(new URL('./.artifacts/', import.meta.url));

// The first run downloads the German -> English Bergamot model (~23 MB)
const MODEL_DOWNLOAD_TIMEOUT_MS = 240_000;

describe('Bergamot offline page translation on Chromium', () => {
	test('reproduces #623: Bergamot error and untranslated page', async () => {
		const extensionPath = resolveExtensionPath();
		await ensureExtensionBuild(extensionPath);

		const fixtureServer = await startFixtureServer();
		onTestFinished(() => fixtureServer.close());

		const pageUrl = process.env.E2E_PAGE_URL ?? fixtureServer.url;

		const browser = await launchBrowser();
		const collector = new ExtensionLogCollector();

		let extensionId: string | null = null;
		let optionsPage: Page | null = null;
		let testPage: Page | null = null;
		let popupPage: Page | null = null;

		onTestFinished(async () => {
			if (process.env.E2E_PAUSE === '1') {
				const extensionIdText = extensionId ?? '<extension was not installed>';
				await waitForUserToContinue(
					'\n=== E2E paused: browser is kept open for inspection ===\n' +
						`Extension ID: ${extensionIdText}\n` +
						`Test page: ${pageUrl}\n` +
						`Popup URL: chrome-extension://${extensionIdText}/pages/popup/popup.html\n` +
						'Service worker console (where the 64 MiB error is logged):\n' +
						'  chrome://extensions -> Developer mode -> this extension -> ' +
						'"service worker" inspect link\n' +
						'Popup console: right-click inside the open popup -> Inspect\n' +
						'Collected extension logs:\n' +
						`${collector.format()}\n` +
						'Press Enter in this terminal to close the browser and finish the test...',
				);
			}
			await browser.close();
		});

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
							await readPopupLanguageLabels(popupPage),
						)}`,
					);
					sections.push(
						`Popup counters: ${JSON.stringify(await readPopupCounters(popupPage))}`,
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

		const writeFailureArtifacts = async () => {
			try {
				await mkdir(artifactsDirectory, { recursive: true });
			} catch (error) {
				console.warn('Failed to create artifacts directory:', error);
				return;
			}

			try {
				await writeFile(
					path.join(artifactsDirectory, 'extension.logs.txt'),
					`${await collectDiagnostics()}\n`,
					'utf8',
				);
			} catch (error) {
				console.warn('Failed to write extension logs:', error);
			}

			const writePageArtifacts = async (page: Page, name: string) => {
				try {
					await writeFile(
						path.join(artifactsDirectory, `${name}.html`),
						await page.content(),
						'utf8',
					);
				} catch (error) {
					console.warn(`Failed to write ${name}.html:`, error);
				}

				try {
					await page.screenshot({
						path: path.join(artifactsDirectory, `${name}.png`),
						fullPage: true,
					});
				} catch (error) {
					console.warn(`Failed to write ${name}.png:`, error);
				}
			};

			if (optionsPage !== null) {
				await writePageArtifacts(optionsPage, 'options');
			}
			if (popupPage !== null) {
				await writePageArtifacts(popupPage, 'popup');
			}
			if (testPage !== null) {
				await writePageArtifacts(testPage, 'page');
			}
		};

		try {
			const extension = await browser.installExtension(extensionPath);
			extensionId = extension.id;
			await attachExtensionLogs(browser, extension, collector);

			const setupPage = await browser.newPage();
			optionsPage = setupPage;
			collector.attachPage(setupPage, 'options');
			await configureBergamotTranslator(setupPage, extension);

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);
			await waitForContentScriptReady(setupPage, page.url());

			await setupPage.close();
			optionsPage = null;
			await page.bringToFront();

			const originalPageText = await readPageText(page);

			const openedPopup = await openPopupForPage(browser, extension, page);
			popupPage = openedPopup;
			collector.attachPage(openedPopup, 'popup');
			await waitForPopupReady(openedPopup);

			const languageLabels = await readPopupLanguageLabels(openedPopup);
			expect(languageLabels).toEqual(['German', 'English']);

			await clickTranslatePage(openedPopup);

			const errorEntry: LogEntry = await waitForOversizedMessageError(
				collector,
				MODEL_DOWNLOAD_TIMEOUT_MS,
				collectDiagnostics,
			);

			console.log(
				`Captured oversized message error in "${errorEntry.source}" (${errorEntry.kind}):\n` +
					errorEntry.text,
			);
			console.log(`Captured extension logs:\n${collector.format()}`);

			expect(errorEntry.text).toMatch(OVERSIZED_MESSAGE_PATTERN);
			expect(errorEntry.text).toMatch(/64\s*MiB/);

			const counters = await waitFor(
				async () => {
					const value = await readPopupCounters(openedPopup);
					return (value['Pending'] ?? 0) > 0 ? value : null;
				},
				{
					timeout: 15_000,
					description: 'popup Pending counter to become greater than zero',
					onTimeout: collectDiagnostics,
				},
			);

			expect(counters['Translated'] ?? 0).toBe(0);
			expect(counters['Pending'] ?? 0).toBeGreaterThan(0);

			const pageTextAfter = await readPageText(page);
			const originalSnippet = originalPageText.trim().slice(0, 60);
			expect(pageTextAfter).toContain(originalSnippet);
		} catch (error) {
			await writeFailureArtifacts();
			throw error;
		}
	});
});
