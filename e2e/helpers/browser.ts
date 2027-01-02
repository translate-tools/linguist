// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import puppeteer, { type Browser } from 'puppeteer';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

export const DEFAULT_EXTENSION_PATH = path.resolve(repositoryRoot, 'build/chromium');

export const resolveExtensionPath = (): string => {
	const configuredPath = process.env.E2E_EXTENSION_PATH;
	return configuredPath ? path.resolve(configuredPath) : DEFAULT_EXTENSION_PATH;
};

export const ensureExtensionBuild = async (extensionPath: string) => {
	const requiredFiles = [
		path.join(extensionPath, 'manifest.json'),
		path.join(extensionPath, 'background-script.js'),
		path.join(extensionPath, 'thirdparty/bergamot/translator.worker.js'),
	];

	const missing: string[] = [];
	for (const file of requiredFiles) {
		try {
			await access(file);
		} catch {
			missing.push(file);
		}
	}

	if (missing.length > 0) {
		throw new Error(
			`Extension build at "${extensionPath}" is incomplete. Missing files:\n` +
				missing.map((file) => `  - ${file}`).join('\n') +
				'\nBuild it with "make build PLATFORMS=chromium" or set E2E_EXTENSION_PATH.',
		);
	}
};

export const launchBrowser = async (): Promise<Browser> => {
	const args = ['--lang=en-US'];
	if (process.env.E2E_NO_SANDBOX === '1') {
		args.push('--no-sandbox', '--disable-dev-shm-usage');
	}

	// E2E_PAUSE implies headed mode so the browser stays visible for inspection
	const isHeaded = process.env.E2E_HEADED === '1' || process.env.E2E_PAUSE === '1';

	try {
		return await puppeteer.launch({
			headless: !isHeaded,
			enableExtensions: true,
			args,
			protocolTimeout: 300_000,
			defaultViewport: { width: 1280, height: 900 },
		});
	} catch (error) {
		if (String(error).includes('Could not find Chrome')) {
			throw new Error(
				'Chrome for Testing is not installed for Puppeteer. ' +
					'Run "npx puppeteer browsers install chrome" in e2e/ and retry.\n' +
					String(error),
			);
		}
		throw error;
	}
};

/**
 * Prints a message and waits for the user to press Enter in the controlling
 * terminal. Falls back to a long wait when no interactive TTY is attached.
 */
export const waitForUserToContinue = async (message: string) => {
	console.log(message);

	const ttyPath = process.platform === 'win32' ? 'CONIN$' : '/dev/tty';
	const gotLine = await new Promise<boolean>((resolve) => {
		const input = createReadStream(ttyPath);
		const reader = createInterface({ input });
		let settled = false;

		const finish = (result: boolean) => {
			if (settled) return;
			settled = true;
			reader.close();
			input.destroy();
			resolve(result);
		};

		input.once('error', () => finish(false));
		reader.once('line', () => finish(true));
	});

	if (!gotLine) {
		console.log(
			'No interactive terminal detected; keeping the browser open for 15 minutes.',
		);
		await new Promise((resolve) => setTimeout(resolve, 15 * 60_000));
	}
};

/**
 * Closes the browser at the end of a test. With E2E_PAUSE=1, prints a banner
 * (provided by the test) and waits for Enter, keeping the browser open so the
 * final state can be explored.
 */
export const closeBrowserForTest = async (
	browser: Browser,
	describeState: () => string,
) => {
	if (process.env.E2E_PAUSE === '1') {
		await waitForUserToContinue(
			'\n=== E2E paused: browser is kept open for inspection ===\n' +
				`${describeState()}\n` +
				'Press Enter in this terminal to close the browser and finish the test...',
		);
	}
	await browser.close();
};
