// cspell:ignore vitest e2e E2E

import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const e2eDirectory = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
	test: {
		environment: 'node',
		dir: e2eDirectory,
		include: ['**/*.e2e.ts'],
		// Bergamot models are downloaded from the network on first run
		testTimeout: 300_000,
		hookTimeout: 60_000,
		fileParallelism: false,
	},
});
