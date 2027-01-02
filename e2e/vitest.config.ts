// cspell:ignore vitest e2e E2E

import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const e2eDirectory = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
	test: {
		environment: 'node',
		dir: e2eDirectory,
		include: ['tests/**/*.e2e.ts'],
		// Tests launch a real browser and use external network services
		testTimeout: 300_000,
		hookTimeout: 60_000,
		fileParallelism: false,
	},
});
