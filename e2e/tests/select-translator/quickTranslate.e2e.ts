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
	selectTextWithMouse,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import {
	openOptionsPage,
	saveOptions,
	SELECT_TRANSLATOR_MODE_OPTION_TITLE,
	setSelectOptionByTitle,
	waitForStoredAppConfig,
} from '../../helpers/optionsPage';
import { installTestExtension } from '../../helpers/session';
import { PageDomProbe } from '../../helpers/shadowDom';
import { startFixtureServer } from '../../helpers/staticServer';
import { holdKeyFrame, recordPageVideo } from '../../helpers/video';

const ARTIFACT_NAME = 'select-translator-quick-translate';

const TRANSLATION_BODY_CLASS = 'TextTranslator-Body';
const TRANSLATE_BUTTON_CLASS = 'TextTranslatorPopup-TranslateButton';
const TEXT_TRANSLATOR_CLASS = 'TextTranslator';

describe('Select translator', () => {
	test('translates selected text instantly in quick translate mode', async () => {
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
					sections.push(`Page text: ${await testPage.evaluate(() => document.body.innerText)}`);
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
			await setSelectOptionByTitle(
				setupPage,
				SELECT_TRANSLATOR_MODE_OPTION_TITLE,
				'Translate text instantly',
			);
			await saveOptions(setupPage);
			await waitForStoredAppConfig(
				setupPage,
				'selectTranslator.mode',
				'quickTranslate',
			);
			await setupPage.close();
			optionsPage = null;

			const page = await browser.newPage();
			testPage = page;
			collector.attachPage(page, 'page');
			await recordPageVideo(page, { name: ARTIFACT_NAME, fileName: 'page.mp4' });
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);
			await page.bringToFront();

			const probe = new PageDomProbe(page);
			onTestFinished(() => probe.dispose());
			await vi.waitUntil(
				async () =>
					(await probe.findNodes((node) => node.hasClosedShadowRoot))[0],
				{ timeout: 15_000, interval: 100 },
			);

			const selection = await selectTextWithMouse(page, '#selection-target');
			expect(selection.trim().length).toBeGreaterThan(0);

			// Translation appears without pressing any translate button
			const translated = await vi.waitUntil(
				async () => {
					const bodies = await probe.findNodes((node) =>
						(node.attributes.class ?? '').includes(TRANSLATION_BODY_CLASS),
					);
					for (const body of bodies) {
						const text = (await probe.getTextContent(body)).trim();
						if (text.length > 0 && text !== selection.trim()) return text;
					}
					return undefined;
				},
				{ timeout: 20_000, interval: 100 },
			);
			console.log(
				`Selected: "${selection.trim()}" -> Translated: "${translated}"`,
			);
			expect(translated).not.toBe(selection.trim());

			const translateButtons = await probe.findNodes((node) =>
				(node.attributes.class ?? '').includes(TRANSLATE_BUTTON_CLASS),
			);
			expect(translateButtons).toHaveLength(0);

			await holdKeyFrame(1_000);

			await page.keyboard.press('Escape');
			await vi.waitUntil(
				async () =>
					(
						await probe.findNodes((node) =>
							(node.attributes.class ?? '').includes(TEXT_TRANSLATOR_CLASS),
						)
					).length === 0,
				{ timeout: 5_000, interval: 100 },
			);
			await holdKeyFrame(300);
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
