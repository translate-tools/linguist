// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from 'puppeteer';

import { withTimeout } from './withTimeout';

const artifactsRoot = fileURLToPath(new URL('../.artifacts/', import.meta.url));

// Screenshot of a background tab never returns in Linux headless Chrome
// (chromium issue 571157133), so artifact captures are bounded
const ARTIFACT_CAPTURE_TIMEOUT_MS = 5_000;

/**
 * Directory for artifacts of a test: `e2e/.artifacts/<name>/`
 */
export const resolveArtifactDirectory = (name: string) => path.join(artifactsRoot, name);

export type ArtifactOptions = {
	name: string;
	logsText: string;
	pages?: Record<string, Page | null | undefined>;
};

/**
 * Writes failure diagnostics (collected logs, page HTML and screenshots) to
 * `e2e/.artifacts/<name>/`. Individual failures never mask the original error.
 */
export const writeFailureArtifacts = async ({
	name,
	logsText,
	pages = {},
}: ArtifactOptions) => {
	const directory = resolveArtifactDirectory(name);

	try {
		await mkdir(directory, { recursive: true });
	} catch (error) {
		console.warn('Failed to create artifacts directory:', error);
		return;
	}

	try {
		await writeFile(path.join(directory, 'extension.logs.txt'), `${logsText}\n`, 'utf8');
	} catch (error) {
		console.warn('Failed to write extension logs:', error);
	}

	for (const [pageName, page] of Object.entries(pages)) {
		if (page === null || page === undefined) continue;

		try {
			const content = await withTimeout(
				page.content(),
				ARTIFACT_CAPTURE_TIMEOUT_MS,
				null,
			);
			if (content === null) {
				console.warn(`Timed out writing ${pageName}.html: page is not responding`);
			} else {
				await writeFile(path.join(directory, `${pageName}.html`), content, 'utf8');
			}
		} catch (error) {
			console.warn(`Failed to write ${pageName}.html:`, error);
		}

		try {
			const written = await withTimeout(
				page
					.screenshot({
						path: path.join(directory, `${pageName}.png`),
						fullPage: true,
					})
					.then(() => true),
				ARTIFACT_CAPTURE_TIMEOUT_MS,
				false,
			);
			if (!written) {
				console.warn(
					`Timed out writing ${pageName}.png: page is not responding (background tab?)`,
				);
			}
		} catch (error) {
			console.warn(`Failed to write ${pageName}.png:`, error);
		}
	}
};
