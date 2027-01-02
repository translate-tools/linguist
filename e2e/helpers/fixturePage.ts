// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Extension, Page } from 'puppeteer';
import { vi } from 'vitest';

import {
	degenerateTranslationError,
	isCollapsedTranslation,
} from './translation';
import { withTimeout } from './withTimeout';

// One ping attempt that never settles must not eat the whole readiness timeout
const PING_ATTEMPT_TIMEOUT_MS = 5_000;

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
 *
 * The ping is retried from Node, not with `extensionPage.waitForFunction`, which
 * polls with `requestAnimationFrame` by default (Puppeteer `RAFPoller`): it
 * evaluates the predicate once and retries only on animation frames, and those
 * are paused in background tabs. The extension page that sends the ping is
 * usually in the background while the fixture page is the active tab, so a
 * single failed evaluation would never be retried and the wait could only end
 * with a timeout.
 */
export const waitForContentScriptReady = async (
	extensionPage: Page,
	pageUrl: string,
	timeout = 15_000,
) => {
	let lastAttempt = 'no ping attempt has completed';

	try {
		await vi.waitUntil(
			async () => {
				lastAttempt = await withTimeout(
					extensionPage
						.evaluate(async (targetUrl: string) => {
							const extensionGlobal = globalThis as unknown as {
								chrome?: {
									tabs?: {
										query(
											query: Record<string, unknown>,
										): Promise<{ id?: number; url?: string }[]>;
										sendMessage(
											tabId: number,
											message: unknown,
										): Promise<unknown>;
									};
								};
							};

							const tabs = await extensionGlobal.chrome?.tabs?.query({});
							if (!tabs) return 'chrome.tabs is not available on the page';

							const tab = tabs.find((item) => item.url === targetUrl);
							if (!tab || tab.id === undefined) {
								return `tab "${targetUrl}" is not found among ${tabs
									.map((item) => `"${item.url}"`)
									.join(', ')}`;
							}

							try {
								const response = await extensionGlobal.chrome?.tabs?.sendMessage(
									tab.id,
									{ action: 'ping' },
								);
								return response === 'pong'
									? 'pong'
									: `unexpected ping response: ${String(response)}`;
							} catch (error) {
								return `ping failed: ${String(error)}`;
							}
						}, pageUrl)
						.catch((error) => `ping attempt failed: ${String(error)}`),
					PING_ATTEMPT_TIMEOUT_MS,
					'ping attempt did not settle',
				);

				return lastAttempt === 'pong';
			},
			{ timeout, interval: 250 },
		);
	} catch (error) {
		const visibility = await withTimeout(
			extensionPage.evaluate(() => document.visibilityState).catch(() => 'unknown'),
			2_000,
			'unknown',
		);

		if (error instanceof Error) {
			error.message =
				`${error.message}\n` +
				`Content script at "${pageUrl}" did not answer the readiness ping.\n` +
				`Extension page visibility: ${visibility}\n` +
				`Last ping attempt: ${lastAttempt}`;
		}
		throw error;
	}
};

/**
 * Waits until the translated page text satisfies `isTranslated`.
 *
 * Fails fast when the translation collapsed the page text: the online provider
 * answered with a degenerate translation and the extension renders it as-is, so
 * waiting for translated text could only time out.
 */
export const waitForTranslatedPageText = (
	page: Page,
	options: {
		originalText: string;
		isTranslated: (translatedText: string) => boolean;
		timeout?: number;
	},
): Promise<string> =>
	// The wait resolves only with a text that satisfied `isTranslated`
	vi.waitUntil(
		async () => {
			const text = await readPageText(page);
			if (isCollapsedTranslation(options.originalText, text)) {
				throw degenerateTranslationError(options.originalText, text);
			}

			return options.isTranslated(text) ? text : undefined;
		},
		{ timeout: options.timeout ?? 30_000, interval: 250 },
	) as Promise<string>;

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
