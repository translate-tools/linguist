// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type {
	Browser,
	ConsoleMessage,
	Page,
	RemoteException,
	Target,
	WebWorker,
} from 'puppeteer';
import { vi } from 'vitest';

export type LogKind = 'console' | 'exception';

export type LogEntry = {
	source: string;
	kind: LogKind;
	text: string;
};

const formatException = (exception: RemoteException): string => {
	const text = exception.text() || exception.name() || 'Unknown exception';
	const stack = exception
		.stackTrace()
		.map((frame) => {
			const functionName = frame.functionName || '<anonymous>';
			const url = frame.url ?? '';
			const line = frame.lineNumber ?? '?';
			const column = frame.columnNumber ?? '?';
			return `    at ${functionName} (${url}:${line}:${column})`;
		})
		.join('\n');

	return stack ? `${text}\n${stack}` : text;
};

/**
 * Collects console output and uncaught exceptions from extension pages and
 * the extension service worker (via Puppeteer's native events).
 */
export class ExtensionLogCollector {
	private readonly entries: LogEntry[] = [];

	public snapshot(): LogEntry[] {
		return [...this.entries];
	}

	public findEntry(predicate: (entry: LogEntry) => boolean): LogEntry | null {
		return this.entries.find(predicate) ?? null;
	}

	public format(): string {
		if (this.entries.length === 0) {
			return 'No extension console messages or exceptions were captured.';
		}

		return this.entries
			.map((entry) => `[${entry.source}][${entry.kind}] ${entry.text}`)
			.join('\n');
	}

	public attachPage(page: Page, source: string) {
		page.on('console', (message: ConsoleMessage) => {
			this.add({
				source,
				kind: 'console',
				text: `[${message.type()}] ${message.text()}`,
			});
		});

		page.on('exception', (exception: RemoteException) => {
			this.add({ source, kind: 'exception', text: formatException(exception) });
		});
	}

	public attachWorker(worker: WebWorker, source: string) {
		worker.on('console', (message: ConsoleMessage) => {
			this.add({
				source,
				kind: 'console',
				text: `[${message.type()}] ${message.text()}`,
			});
		});

		worker.on('exception', (exception: RemoteException) => {
			this.add({ source, kind: 'exception', text: formatException(exception) });
		});
	}

	private add(entry: LogEntry) {
		this.entries.push(entry);
	}
}

const isServiceWorkerTarget = (target: Target) =>
	target.type() === 'service_worker' &&
	target.url().endsWith('/background-script.js');

/**
 * Subscribes the collector to the extension service worker, now and after
 * service worker restarts.
 */
export const attachExtensionLogs = async (
	browser: Browser,
	collector: ExtensionLogCollector,
) => {
	const handledTargets = new WeakSet<Target>();

	const attachWorkerTarget = async (target: Target) => {
		if (handledTargets.has(target)) return;

		const worker = await target.worker();
		if (worker === null) return;

		handledTargets.add(target);
		collector.attachWorker(worker, 'service-worker');
	};

	browser.on('targetcreated', (target) => {
		if (isServiceWorkerTarget(target)) {
			void attachWorkerTarget(target).catch(() => {});
		}
	});

	const existingTarget = browser.targets().find(isServiceWorkerTarget);
	const workerTarget =
		existingTarget ??
		(await browser.waitForTarget(isServiceWorkerTarget, { timeout: 30_000 }));

	const worker = await vi.waitUntil(
		async () => (await workerTarget.worker()) ?? undefined,
		{ timeout: 30_000, interval: 50 },
	);
	handledTargets.add(workerTarget);
	collector.attachWorker(worker, 'service-worker');
};


