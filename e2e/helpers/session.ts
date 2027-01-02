// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { Browser, Extension } from 'puppeteer';

import { attachExtensionLogs, ExtensionLogCollector } from './logs';

export type InstalledTestExtension = {
	extension: Extension;
	logs: ExtensionLogCollector;
};

/**
 * Installs the unpacked extension into the browser and starts collecting its
 * console/exception output from the service worker and offscreen documents.
 */
export const installTestExtension = async (
	browser: Browser,
	extensionPath: string,
	logs: ExtensionLogCollector = new ExtensionLogCollector(),
): Promise<InstalledTestExtension> => {
	const extension = await browser.installExtension(extensionPath);
	await attachExtensionLogs(browser, extension, logs);
	return { extension, logs };
};
