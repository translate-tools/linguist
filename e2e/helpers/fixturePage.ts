// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Extension, Page } from 'puppeteer';
import { vi } from 'vitest';

export const readPageText = (page: Page) =>
	page.evaluate(() => document.body.innerText);

export const waitForContentScriptRealm = async (
	page: Page,
	extension: Extension,
	timeout = 15_000,
) => {
	await vi.waitUntil(
		() =>
			page.extensionRealms().some((realm) => {
				const realmExtension = realm.extension();
				if (realmExtension) return realmExtension.id === extension.id;
				return realm.origin === `chrome-extension://${extension.id}`;
			}),
		{ timeout, interval: 100 },
	);
};

/**
 * Pings the content script from an extension page to wait until it has
 * registered its message handlers.
 */
export const waitForContentScriptReady = async (
	extensionPage: Page,
	pageUrl: string,
	timeout = 15_000,
) => {
	await extensionPage.waitForFunction(
		async (targetUrl: string) => {
			const extensionGlobal = globalThis as unknown as {
				chrome?: {
					tabs?: {
						query(
							query: Record<string, unknown>,
						): Promise<{ id?: number; url?: string }[]>;
						sendMessage(tabId: number, message: unknown): Promise<unknown>;
					};
				};
			};

			const tabs = await extensionGlobal.chrome?.tabs?.query({});
			if (!tabs) return false;

			const tab = tabs.find((item) => item.url === targetUrl);
			if (!tab || tab.id === undefined) return false;

			try {
				const response = await extensionGlobal.chrome?.tabs?.sendMessage(tab.id, {
					action: 'ping',
				});
				return response === 'pong';
			} catch {
				return false;
			}
		},
		{ timeout },
		pageUrl,
	);
};

/**
 * Drags the mouse across the element text to select it as a user would.
 * Returns the resulting selection text.
 */
export const selectTextWithMouse = async (page: Page, selector: string) => {
	const element = await page.$(selector);
	if (element === null) {
		throw new Error(`Element "${selector}" not found`);
	}

	await element.evaluate((node) => {
		node.scrollIntoView({ block: 'center' });
	});

	const textRect = await element.evaluate((node) => {
		const range = document.createRange();
		range.selectNodeContents(node);
		const rect = range.getBoundingClientRect();
		return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
	});

	const y = textRect.y + textRect.height / 2;
	await page.mouse.move(textRect.x + 1, y);
	await page.mouse.down();
	await page.mouse.move(textRect.x + textRect.width - 1, y, { steps: 10 });
	await page.mouse.up();

	return page.evaluate(() => window.getSelection()?.toString() ?? '');
};
