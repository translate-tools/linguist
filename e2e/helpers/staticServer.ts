// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB sirv

import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sirv from 'sirv';

const fixturesDirectory = path.resolve(
	fileURLToPath(new URL('../fixtures/', import.meta.url)),
);

export type StaticServer = {
	url: string;
	close(): Promise<void>;
};

/**
 * Serves `fixtures/` over HTTP using sirv, so the extension content script is
 * injected into real pages as it would be on the web. Address specific
 * fixtures by filename, e.g. `${server.url}germanPage.html`.
 */
export const startFixtureServer = async (): Promise<StaticServer> => {
	const serveFixtures = sirv(fixturesDirectory, { dev: true });

	const server = createServer((request, response) => {
		serveFixtures(request, response, () => {
			response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
			response.end('Not found');
		});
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


