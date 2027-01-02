// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixturesDirectory = path.resolve(
	fileURLToPath(new URL('../fixtures/', import.meta.url)),
);

export type StaticServer = {
	url: string;
	close(): Promise<void>;
};

const contentTypeFor = (filePath: string) => {
	if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
	if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
	if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) {
		return 'text/javascript; charset=utf-8';
	}
	if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
	if (filePath.endsWith('.svg')) return 'image/svg+xml';
	return 'application/octet-stream';
};

/**
 * Serves everything from `fixtures/` over HTTP, so the extension content
 * script is injected into real pages as it would be on the web.
 * `/` maps to `germanPage.html`.
 */
export const startFixtureServer = async (): Promise<StaticServer> => {
	const server = createServer(async (request, response) => {
		const requestPath = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
		const relativePath =
			requestPath === '/' ? 'germanPage.html' : requestPath.replace(/^\/+/, '');
		const resolvedPath = path.resolve(fixturesDirectory, relativePath);

		if (
			resolvedPath !== fixturesDirectory &&
			!resolvedPath.startsWith(`${fixturesDirectory}${path.sep}`)
		) {
			response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
			response.end('Forbidden');
			return;
		}

		try {
			const contents = await readFile(resolvedPath);
			response.writeHead(200, {
				'content-type': contentTypeFor(resolvedPath),
				'cache-control': 'no-store',
			});
			response.end(contents);
		} catch {
			response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
			response.end('Not found');
		}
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

