// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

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
	readPageText,
	selectTextWithMouse,
	waitForContentScriptRealm,
} from '../../helpers/fixturePage';
import { ExtensionLogCollector } from '../../helpers/logs';
import { installTestExtension } from '../../helpers/session';
import { PageDomProbe } from '../../helpers/shadowDom';
import { startFixtureServer } from '../../helpers/staticServer';
import { waitFor } from '../../helpers/wait';

const TRANSLATE_BUTTON_CLASS = 'TextTranslatorPopup-TranslateButton';
const TRANSLATION_BODY_CLASS = 'TextTranslator-Body';
const TEXT_TRANSLATOR_CLASS = 'TextTranslator';

describe('Select translator', () => {
	test('translates selected text on page and closes popup with Escape', async () => {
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
					'Content-script popup is rendered into a closed shadow root on the page',
					'Collected extension logs:',
					collector.format(),
				].join('\n'),
			),
		);

		let testPage: Page | null = null;
		let domProbe: PageDomProbe | null = null;
		let selectedText: string | null = null;
		let translatedText: string | null = null;

		const collectDiagnostics = async () => {
			const sections = [
				`Collected extension logs:\n${collector.format()}`,
				`Browser targets: ${browser
					.targets()
					.map((target) => `${target.type()} ${target.url()}`)
					.join('; ')}`,
				`Selected text: ${selectedText ?? '<not selected>'}`,
				`Translated text: ${translatedText ?? '<not translated>'}`,
			];

			if (testPage !== null) {
				try {
					sections.push(`Page text: ${await readPageText(testPage)}`);
				} catch (error) {
					sections.push(`Failed to read page text: ${String(error)}`);
				}
			}

			if (domProbe !== null) {
				try {
					const nodes = await domProbe.findNodes((node) =>
						(node.attributes.class ?? '').includes(TEXT_TRANSLATOR_CLASS),
					);
					const snippets: string[] = [];
					for (const node of nodes.slice(0, 10)) {
						snippets.push(await domProbe.getOuterHTML(node));
					}
					sections.push(
						`Shadow DOM popup nodes:\n${snippets.join('\n') || '<none>'}`,
					);
				} catch (error) {
					sections.push(`Failed to inspect shadow DOM: ${String(error)}`);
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
			await page.goto(pageUrl, { waitUntil: 'load' });
			await waitForContentScriptRealm(page, extension);

			const probe = new PageDomProbe(page);
			domProbe = probe;
			onTestFinished(() => probe.dispose());

			// The content script starts the select translator by creating a closed
			// shadow root, which is the readiness signal before it is interacted with
			await probe.waitForNode((node) => node.hasClosedShadowRoot, {
				timeout: 15_000,
				description: 'content script shadow DOM root for the select translator',
				onTimeout: collectDiagnostics,
			});

			await page.bringToFront();

			const selection = await selectTextWithMouse(page, '#selection-target');
			selectedText = selection;
			expect(selection.trim().length).toBeGreaterThan(0);

			const translateButton = await probe.waitForNode(
				(node) => (node.attributes.class ?? '').includes(TRANSLATE_BUTTON_CLASS),
				{
					timeout: 5_000,
					description: 'on-page translate button after text selection',
					onTimeout: collectDiagnostics,
				},
			);

			await probe.clickNode(page, translateButton);

			const translated = await waitFor(
				async () => {
					const bodies = await probe.findNodes(
						(node) =>
							(node.attributes.class ?? '').includes(TRANSLATION_BODY_CLASS),
					);

					for (const body of bodies) {
						const text = (await probe.getTextContent(body)).trim();
						if (text.length > 0 && text !== selection.trim()) {
							return text;
						}
					}

					return null;
				},
				{
					timeout: 20_000,
					description: 'translated text to appear in the on-page popup',
					onTimeout: collectDiagnostics,
				},
			);

			translatedText = translated;
			console.log(
				`Selected: "${selection.trim()}" -> Translated: "${translated}"`,
			);
			expect(translated).not.toBe(selection.trim());

			await page.keyboard.press('Escape');

			await waitFor(
				async () => {
					const remainingNodes = await probe.findNodes((node) =>
						(node.attributes.class ?? '').includes(TEXT_TRANSLATOR_CLASS),
					);
					return remainingNodes.length === 0;
				},
				{
					timeout: 5_000,
					description: 'on-page translation popup to close after pressing Escape',
					onTimeout: collectDiagnostics,
				},
			);
		} catch (error) {
			await writeFailureArtifacts({
				name: 'select-translator-text-selection',
				logsText: await collectDiagnostics(),
				pages: { page: testPage },
			});
			throw error;
		}
	});
});

