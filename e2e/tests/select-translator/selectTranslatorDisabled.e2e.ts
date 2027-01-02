// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E vitest

import type { Page } from 'puppeteer';
import { describe, expect, onTestFinished, test } from 'vitest';

import { writeFailureArtifacts } from '../../helpers/artifacts';
import {
	closeBrowserForTest,
	ensureExtensionBuild,
	launchBrowser,
	resolveExtensionPath,
} from '../../helpers/browser';
import {
	selectTextWithMouse,
	waitForContentScriptReady,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import {
	openOptionsPage,
	saveOptions,
	SELECT_TRANSLATOR_ENABLED_CHECKBOX,
	setCheckboxByLabel,
	waitForStoredAppConfig,
} from '../../helpers/optionsPage';
import { installTestExtension } from '../../helpers/session';
import { PageDomProbe } from '../../helpers/shadowDom';
import { startFixtureServer } from '../../helpers/staticServer';

const ARTIFACT_NAME = 'select-translator-disabled';

const TEXT_TRANSLATOR_CLASS = 'TextTranslator';

describe('Select translator', () => {
	test('shows no translate UI when the feature is disabled in settings', async () => {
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
					sections.push(
						`Page text: ${await testPage.evaluate(() => document.body.innerText)}`,
					);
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
			await openOptionsPage(setupPage, extension);
			await setCheckboxByLabel(setupPage, SELECT_TRANSLATOR_ENABLED_CHECKBOX, false);
			await saveOptions(setupPage);
			await waitForStoredAppConfig(setupPage, 'selectTranslator.enabled', false);

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);
			await waitForContentScriptReady(setupPage, page.url());

			await setupPage.close();
			optionsPage = null;
			await page.bringToFront();

			const probe = new PageDomProbe(page);
			onTestFinished(() => probe.dispose());

			const selection = await selectTextWithMouse(page, '#selection-target');
			expect(selection.trim().length).toBeGreaterThan(0);

			// Negative assertion: observe the page for a while and ensure the
			// translate UI never appears (deliberate observation window)
			const observationDeadline = Date.now() + 1_500;
			let observedNodes = 0;
			while (Date.now() < observationDeadline) {
				observedNodes += (
					await probe.findNodes(
						(node) =>
							(node.attributes.class ?? '').includes(TEXT_TRANSLATOR_CLASS) ||
							node.hasClosedShadowRoot,
					)
				).length;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(observedNodes).toBe(0);
		} catch (error) {
			const diagnostics = await collectDiagnostics();
			await writeFailureArtifacts({
				name: ARTIFACT_NAME,
				logsText: diagnostics,
				pages: { options: optionsPage, page: testPage },
			});
			if (error instanceof Error) {
				error.message = `${error.message}\n\n${diagnostics}`;
			}
			throw error;
		}
	});
});
