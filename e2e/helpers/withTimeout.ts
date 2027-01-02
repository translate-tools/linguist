// cspell:ignore e2e E2E vitest

/**
 * Resolves with `fallback` if `promise` does not settle within `timeoutMs`.
 * The original promise stays pending, but its eventual rejection is handled
 * by `Promise.race` and cannot become an unhandled rejection.
 */
export const withTimeout = async <T>(
	promise: Promise<T>,
	timeoutMs: number,
	fallback: T,
): Promise<T> => {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((resolve) => {
				timer = setTimeout(() => resolve(fallback), timeoutMs);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
};
