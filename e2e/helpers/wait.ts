// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

export type WaitForOptions = {
	timeout: number;
	description: string;
	interval?: number;
	onTimeout?: () => string | Promise<string>;
};

/**
 * Polls a synchronous or asynchronous check until it returns a truthy value.
 * Throws a descriptive error (with optional diagnostics) on timeout.
 */
export const waitFor = async <T>(
	check: () => T | null | undefined | false | Promise<T | null | undefined | false>,
	options: WaitForOptions,
): Promise<T> => {
	const startedAt = Date.now();
	const interval = options.interval ?? 100;
	let lastError: unknown = null;

	for (;;) {
		try {
			const value = await check();
			if (value) return value;
		} catch (error) {
			lastError = error;
		}

		if (Date.now() - startedAt >= options.timeout) {
			break;
		}

		await new Promise((resolve) => setTimeout(resolve, interval));
	}

	let details = '';
	if (options.onTimeout) {
		try {
			details = await options.onTimeout();
		} catch (error) {
			details = `Failed to collect diagnostics: ${String(error)}`;
		}
	}

	throw new Error(
		`Timed out after ${options.timeout}ms waiting for ${options.description}` +
			(lastError ? `\nLast error: ${String(lastError)}` : '') +
			(details ? `\n${details}` : ''),
	);
};
