// cspell:ignore vitest e2e E2E

import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const e2eDirectory = fileURLToPath(new URL('.', import.meta.url));

// Every test file launches its own browser and installs the extension into a
// fresh profile, so files are independent and run in parallel. A worker costs
// one Chrome instance (plus an ffmpeg encoder when recording), so parallelism
// is capped: use half of the available cores, at most 4. Tests are mostly
// network-bound, so more workers stop helping once Chrome/ffmpeg saturate the
// CPU, and bursts are visible to the external translation services.
const DEFAULT_MAX_WORKERS = Math.max(
	1,
	Math.min(4, Math.floor(availableParallelism() / 2)),
);

const readMaxWorkers = () => {
	const configured = process.env.E2E_WORKERS;
	if (configured === undefined || configured.trim() === '') {
		return DEFAULT_MAX_WORKERS;
	}

	const parsed = Number(configured);
	if (!Number.isInteger(parsed) || parsed < 1) {
		throw new Error(
			`E2E_WORKERS must be a positive integer, got "${configured}"`,
		);
	}

	return parsed;
};

export default defineConfig({
	test: {
		environment: 'node',
		dir: e2eDirectory,
		include: ['tests/**/*.e2e.ts'],
		// Tests launch a real browser and use external network services
		testTimeout: 300_000,
		hookTimeout: 60_000,
		// Vitest forks isolate each test file in its own process, which Puppeteer
		// (Chrome child processes and CDP sessions) expects
		pool: 'forks',
		maxWorkers: readMaxWorkers(),
	},
});

