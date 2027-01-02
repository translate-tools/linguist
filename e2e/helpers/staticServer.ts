// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixturesDirectory = fileURLToPath(new URL('../fixtures/', import.meta.url));

export type StaticServer = {
	url: string;
	close(): Promise<void>;
};

/**
 * Serves the local German fixture page over HTTP, so the extension content
 * script is injected into a real page as it would be on the web.
 */
export const startFixtureServer = async (): Promise<StaticServer> => {
	const page = await readFile(path.join(fixturesDirectory, 'germanPage.html'));

	const server = createServer((request, response) => {
		if (request.url === '/' || request.url === '/germanPage.html') {
			response.writeHead(200, {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
			});
			response.end(page);
			return;
		}

		response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
		response.end('Not found');
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			server.off('error', reject);
			resolve();
		});
	});

	const address = server.address();
	if (address === null || typeof address === 'string') {
		server.close();
		throw new Error('Failed to get the fixture server address');
	}

	return {
		url: `http://127.0.0.1:${address.port}/`,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			}),
	};
};
