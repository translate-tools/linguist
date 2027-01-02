// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type {
	Browser,
	ConsoleMessage,
	Extension,
	Page,
	RemoteException,
	Target,
	WebWorker,
} from 'puppeteer';

import { waitFor } from './wait';

export type LogKind = 'console' | 'exception' | 'cdp-console' | 'cdp-exception';

export type LogEntry = {
	source: string;
	kind: LogKind;
	text: string;
};

type CdpExceptionDetails = {
	text?: string;
	exception?: { description?: string; value?: unknown };
};

type CdpExceptionThrownEvent = {
	exceptionDetails?: CdpExceptionDetails;
};

type CdpConsoleAPICalledEvent = {
	type?: string;
	args?: { value?: unknown; description?: string }[];
};

type CdpSessionLike = {
	send(method: string, params?: Record<string, unknown>): Promise<unknown>;
	on(event: string, handler: (event: unknown) => void): void;
};

const formatException = (exception: RemoteException): string => {
	const name = exception.name() ?? '';
	const text = exception.text() ?? '';
	const header = text || name || 'Unknown exception';

	let stack = '';
	try {
		const frames = exception.stackTrace();
		stack = frames
			.map((frame) => {
				const functionName = frame.functionName || '<anonymous>';
				const url = frame.url ?? '';
				const line = frame.lineNumber ?? '?';
				const column = frame.columnNumber ?? '?';
				return `    at ${functionName} (${url}:${line}:${column})`;
			})
			.join('\n');
	} catch {
		stack = '';
	}

	return stack ? `${header}\n${stack}` : header;
};

/**
 * Collects console output and uncaught exceptions from every extension context.
 */
export class ExtensionLogCollector {
	private readonly entries: LogEntry[] = [];
	private readonly attachedTargets = new WeakSet<Target>();
	private readonly attachedSources = new Set<string>();

	public snapshot(): LogEntry[] {
		return [...this.entries];
	}

	public hasAttachedSource(source: string): boolean {
		return this.attachedSources.has(source);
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
		this.attachedSources.add(source);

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

	public async attachWorker(worker: WebWorker, source: string) {
		this.attachedSources.add(source);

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

		try {
			const client = worker.client as unknown as CdpSessionLike;
			await client.send('Runtime.enable');
			this.attachCdpEvents(client, source);
		} catch (error) {
			this.add({
				source,
				kind: 'cdp-exception',
				text: `Failed to enable CDP Runtime for worker: ${String(error)}`,
			});
		}
	}

	public async attachTarget(target: Target, source: string) {
		if (this.attachedTargets.has(target)) return;
		this.attachedTargets.add(target);

		try {
			const session = await target.createCDPSession();
			const client = session as unknown as CdpSessionLike;
			await client.send('Runtime.enable');
			this.attachCdpEvents(client, source);
			this.attachedSources.add(source);
		} catch {
			// Target does not support CDP attachment; other collectors still work
		}
	}

	/**
	 * Waits for a log entry matching the predicate. Optionally fails fast when
	 * an entry matching `failFast` appears first.
	 */
	public async waitForEntry(
		predicate: (entry: LogEntry) => boolean,
		options: {
			timeout: number;
			interval?: number;
			description?: string;
			onTimeout?: () => string | Promise<string>;
			failFast?: (entry: LogEntry) => boolean;
			failFastMessage?: string;
		},
	): Promise<LogEntry> {
		const startedAt = Date.now();
		const interval = options.interval ?? 250;

		for (;;) {
			const entry = this.findEntry(predicate);
			if (entry !== null) return entry;

			if (options.failFast) {
				const failure = this.findEntry(options.failFast);
				if (failure !== null) {
					throw new Error(
						`${options.failFastMessage ?? 'Unexpected error before the expected entry.'}\n` +
							this.format(),
					);
				}
			}

			if (Date.now() - startedAt >= options.timeout) {
				const details = options.onTimeout
					? await options.onTimeout()
					: this.format();
				throw new Error(
					`Timed out after ${options.timeout}ms waiting for ${
						options.description ?? 'an expected log entry'
					}.\n${details}`,
				);
			}

			await new Promise((resolve) => setTimeout(resolve, interval));
		}
	}

	private attachCdpEvents(client: CdpSessionLike, source: string) {
		client.on('Runtime.exceptionThrown', (rawEvent) => {
			const event = rawEvent as CdpExceptionThrownEvent;
			const details = event.exceptionDetails;
			const description = details?.exception?.description;
			const value = details?.exception?.value;
			const text =
				description ??
				(value === undefined || value === null ? details?.text : String(value)) ??
				'';

			if (text) {
				this.add({ source, kind: 'cdp-exception', text });
			}
		});

		client.on('Runtime.consoleAPICalled', (rawEvent) => {
			const event = rawEvent as CdpConsoleAPICalledEvent;
			const args = event.args ?? [];
			const text = args
				.map((arg) => {
					if (arg.description !== undefined) return arg.description;
					if (arg.value !== undefined && arg.value !== null) {
						return String(arg.value);
					}
					return '';
				})
				.join(' ');

			if (text) {
				this.add({
					source,
					kind: 'cdp-console',
					text: `[${event.type ?? 'log'}] ${text}`,
				});
			}
		});
	}

	private add(entry: LogEntry) {
		this.entries.push(entry);
	}
}

/**
 * Subscribes the collector to the extension service worker and offscreen
 * documents (now and when they are created/restarted later).
 */
export const attachExtensionLogs = async (
	browser: Browser,
	extension: Extension,
	collector: ExtensionLogCollector,
) => {
	const extensionOrigin = `chrome-extension://${extension.id}/`;
	const handledTargets = new WeakSet<Target>();

	const isServiceWorkerTarget = (target: Target) =>
		target.type() === 'service_worker' &&
		target.url().endsWith('/background-script.js');

	const isOffscreenTarget = (target: Target) =>
		target.url().startsWith(extensionOrigin) &&
		target.url().includes('/offscreen-documents/');

	const attachTarget = async (target: Target) => {
		if (handledTargets.has(target)) return;

		if (isServiceWorkerTarget(target)) {
			const worker = await target.worker();
			if (worker === null) return;
			handledTargets.add(target);
			await collector.attachWorker(worker, 'service-worker');
			return;
		}

		if (isOffscreenTarget(target)) {
			handledTargets.add(target);
			const source = `offscreen:${target.url().slice(extensionOrigin.length)}`;
			await collector.attachTarget(target, source);
		}
	};

	browser.on('targetcreated', (target) => {
		void attachTarget(target).catch(() => {});
	});
	browser.on('targetchanged', (target) => {
		void attachTarget(target).catch(() => {});
	});

	for (const target of browser.targets()) {
		await attachTarget(target);
	}

	await waitFor(
		async () => {
			if (collector.hasAttachedSource('service-worker')) return true;

			// The worker may become available later than the target itself
			for (const target of browser.targets()) {
				await attachTarget(target);
			}

			return collector.hasAttachedSource('service-worker');
		},
		{
			timeout: 30_000,
			description: 'extension service worker log collector to attach',
			onTimeout: () =>
				`Browser targets: ${browser
					.targets()
					.map((target) => `${target.type()} ${target.url()}`)
					.join('; ')}`,
		},
	);
};

