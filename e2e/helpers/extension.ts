// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import puppeteer, {
	type Browser,
	type ConsoleMessage,
	type ElementHandle,
	type Extension,
	type Page,
	type RemoteException,
	type Target,
	type WebWorker,
} from 'puppeteer';

import { waitFor } from './wait';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

export const DEFAULT_EXTENSION_PATH = path.resolve(repositoryRoot, 'build/chromium');

export const BERGAMOT_TRANSLATOR_ID = 'BergamotTranslator';
export const BERGAMOT_TRANSLATOR_LABEL = 'Bergamot - Offline translator';
export const TRANSLATOR_MODULE_OPTION_TITLE = 'Translation module';

export const OVERSIZED_MESSAGE_PATTERN =
	/exceeded maximum allowed size of 64\s*MiB/i;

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

	public findOversizedMessageError(): LogEntry | null {
		return this.findEntry((entry) => OVERSIZED_MESSAGE_PATTERN.test(entry.text));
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

export const resolveExtensionPath = (): string => {
	const configuredPath = process.env.E2E_EXTENSION_PATH;
	return configuredPath ? path.resolve(configuredPath) : DEFAULT_EXTENSION_PATH;
};

export const ensureExtensionBuild = async (extensionPath: string) => {
	const requiredFiles = [
		path.join(extensionPath, 'manifest.json'),
		path.join(extensionPath, 'background-script.js'),
		path.join(extensionPath, 'thirdparty/bergamot/translator.worker.js'),
	];

	const missing: string[] = [];
	for (const file of requiredFiles) {
		try {
			await access(file);
		} catch {
			missing.push(file);
		}
	}

	if (missing.length > 0) {
		throw new Error(
			`Extension build at "${extensionPath}" is incomplete. Missing files:\n` +
				missing.map((file) => `  - ${file}`).join('\n') +
				'\nBuild it with "make build PLATFORMS=chromium" or set E2E_EXTENSION_PATH.',
		);
	}
};

export const launchBrowser = async (): Promise<Browser> => {
	const args = ['--lang=en-US'];
	if (process.env.E2E_NO_SANDBOX === '1') {
		args.push('--no-sandbox', '--disable-dev-shm-usage');
	}

	const isPaused = process.env.E2E_PAUSE === '1';
	const isHeaded = process.env.E2E_HEADED === '1' || isPaused;

	try {
		return await puppeteer.launch({
			headless: !isHeaded,
			enableExtensions: true,
			args,
			protocolTimeout: 300_000,
			defaultViewport: { width: 1280, height: 900 },
		});
	} catch (error) {
		if (String(error).includes('Could not find Chrome')) {
			throw new Error(
				'Chrome for Testing is not installed for Puppeteer. ' +
					'Run "npx puppeteer browsers install chrome" in e2e/ and retry.\n' +
					String(error),
			);
		}
		throw error;
	}
};

/**
 * Prints a message and waits for the user to press Enter in the controlling
 * terminal. Falls back to a long wait when no interactive TTY is attached.
 */
export const waitForUserToContinue = async (message: string) => {
	console.log(message);

	const ttyPath = process.platform === 'win32' ? 'CONIN$' : '/dev/tty';
	const gotLine = await new Promise<boolean>((resolve) => {
		const input = createReadStream(ttyPath);
		const reader = createInterface({ input });
		let settled = false;

		const finish = (result: boolean) => {
			if (settled) return;
			settled = true;
			reader.close();
			input.destroy();
			resolve(result);
		};

		input.once('error', () => finish(false));
		reader.once('line', () => finish(true));
	});

	if (!gotLine) {
		console.log(
			'No interactive terminal detected; keeping the browser open for 15 minutes.',
		);
		await new Promise((resolve) => setTimeout(resolve, 15 * 60_000));
	}
};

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

const hoverElement = async (element: ElementHandle<Element>) => {
	await element.evaluate((node) => {
		node.dispatchEvent(
			new MouseEvent('mouseover', {
				bubbles: true,
				cancelable: true,
				view: window,
			}),
		);
		node.dispatchEvent(
			new MouseEvent('mousemove', {
				bubbles: true,
				cancelable: true,
				view: window,
			}),
		);
	});
	// Let React process the hover and update the menu cursor
	await new Promise((resolve) => setTimeout(resolve, 50));
};

/**
 * Clicks an element as a user would, with a DOM click fallback for elements
 * that Puppeteer refuses to click (for example popper-positioned menu items
 * marked as escaped/hidden in headless Chrome).
 */
export const clickElement = async (
	handle: ElementHandle<Node>,
	description: string,
) => {
	const element = handle as ElementHandle<Element>;

	try {
		await element.evaluate((node) => {
			node.scrollIntoView({ block: 'center', inline: 'center' });
		});
		await element.click();
		return;
	} catch (error) {
		const diagnostics = await element.evaluate((node) => {
			const rect = node.getBoundingClientRect();
			const style = window.getComputedStyle(node);
			const popup = node.closest('.Popup');
			const list = node.closest('.Select-List');

			return {
				connected: node.isConnected,
				rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
				visibility: style.visibility,
				display: style.display,
				popupClassName: popup?.className ?? null,
				popupAttributes: popup
					? Array.from(popup.attributes).map(
							(attribute) => `${attribute.name}=${attribute.value}`,
						)
					: [],
				listClassName: list?.className ?? null,
			};
		});

		console.warn(
			`Pointer click failed for ${description}: ${String(error)}\n` +
				`Element diagnostics: ${JSON.stringify(diagnostics)}\n` +
				'Falling back to DOM click.',
		);

		// Hover first: menu-like controls pick the item under the cursor
		await hoverElement(element);
		await element.evaluate((node) => {
			(node as HTMLElement).click();
		});
	}
};

/**
 * Selects the Bergamot translator in the real extension settings UI.
 */
export const configureBergamotTranslator = async (
	optionsPage: Page,
	extension: Extension,
) => {
	const optionsUrl = `chrome-extension://${extension.id}/pages/options/options.html`;
	await optionsPage.goto(optionsUrl, { waitUntil: 'domcontentloaded' });

	await optionsPage.waitForFunction(
		() => document.querySelectorAll('.OptionsPage-OptionTitle').length > 0,
		{ timeout: 30_000 },
	);

	const findSelectTrigger = () =>
		optionsPage.evaluateHandle((title: string) => {
			const titles = Array.from(
				document.querySelectorAll('.OptionsPage-OptionTitle'),
			);
			const titleElement = titles.find(
				(element) => (element.textContent ?? '').trim() === title,
			);
			const section = titleElement?.closest('.OptionsPage-OptionSection');
			return section?.querySelector('button[role="listbox"]') ?? null;
		}, TRANSLATOR_MODULE_OPTION_TITLE);

	const openSelect = async () => {
		const triggerHandle = await findSelectTrigger();
		const trigger = triggerHandle.asElement();
		if (trigger === null) {
			throw new Error(
				`Could not find the "${TRANSLATOR_MODULE_OPTION_TITLE}" select on the options page.`,
			);
		}
		await clickElement(
			trigger,
			`"${TRANSLATOR_MODULE_OPTION_TITLE}" select trigger`,
		);
	};

	const waitForMenuOption = () =>
		optionsPage.waitForFunction(
			(label: string) =>
				Array.from(document.querySelectorAll('[role="option"]')).find(
					(element) => (element.textContent ?? '').trim() === label,
				) ?? null,
			{ timeout: 10_000 },
			BERGAMOT_TRANSLATOR_LABEL,
		);

	const clickLiveMenuOption = async () => {
		await optionsPage.evaluate((label: string) => {
			const liveOption = Array.from(
				document.querySelectorAll('[role="option"]'),
			).find((element) => (element.textContent ?? '').trim() === label);
			if (!liveOption) {
				throw new Error(`Option "${label}" is not present in the DOM`);
			}

			// Menu picks the item under cursor, so hover it first
			liveOption.dispatchEvent(
				new MouseEvent('mouseover', {
					bubbles: true,
					cancelable: true,
					view: window,
				}),
			);
			liveOption.dispatchEvent(
				new MouseEvent('mousemove', {
					bubbles: true,
					cancelable: true,
					view: window,
				}),
			);
		}, BERGAMOT_TRANSLATOR_LABEL);

		await new Promise((resolve) => setTimeout(resolve, 50));

		await optionsPage.evaluate((label: string) => {
			const liveOption = Array.from(
				document.querySelectorAll('[role="option"]'),
			).find((element) => (element.textContent ?? '').trim() === label);
			if (!liveOption) {
				throw new Error(`Option "${label}" is not present in the DOM`);
			}
			(liveOption as HTMLElement).click();
		}, BERGAMOT_TRANSLATOR_LABEL);
	};

	const waitForTriggerLabel = (timeout: number) =>
		optionsPage.waitForFunction(
			(label: string) =>
				Array.from(document.querySelectorAll('button[role="listbox"]')).some(
					(element) => element.getAttribute('aria-label') === label,
				),
			{ timeout },
			BERGAMOT_TRANSLATOR_LABEL,
		);

	await openSelect();

	const optionHandle = await waitForMenuOption();
	const option = optionHandle.asElement();
	if (option === null) {
		throw new Error(`Could not find the "${BERGAMOT_TRANSLATOR_LABEL}" option.`);
	}
	await clickElement(option, `"${BERGAMOT_TRANSLATOR_LABEL}" option`);

	try {
		await waitForTriggerLabel(5_000);
	} catch (error) {
		console.warn(
			`Selecting option "${BERGAMOT_TRANSLATOR_LABEL}" did not change the select value ` +
				`(${String(error)}); retrying with a live DOM lookup.`,
		);

		const hasOpenOption = await optionsPage.evaluate(
			(label: string) =>
				Array.from(document.querySelectorAll('[role="option"]')).some(
					(element) => (element.textContent ?? '').trim() === label,
				),
			BERGAMOT_TRANSLATOR_LABEL,
		);

		if (!hasOpenOption) {
			await openSelect();
			await waitForMenuOption();
		}

		await clickLiveMenuOption();
		await waitForTriggerLabel(10_000);
	}

	const saveButtonHandle = await optionsPage.waitForFunction(
		() =>
			Array.from(document.querySelectorAll('button')).find(
				(element) => (element.textContent ?? '').trim() === 'Save changes',
			) ?? null,
		{ timeout: 10_000 },
	);

	const saveButton = saveButtonHandle.asElement();
	if (saveButton === null) {
		throw new Error('Could not find the "Save changes" button.');
	}
	await clickElement(saveButton, '"Save changes" button');

	await waitFor(
		() =>
			optionsPage.evaluate(async () => {
				const extensionGlobal = globalThis as unknown as {
					chrome?: {
						storage?: {
							local?: {
								get(key: string): Promise<Record<string, unknown>>;
							};
						};
					};
				};

				const stored = await extensionGlobal.chrome?.storage?.local?.get(
					'appConfig',
				);
				const config = stored?.['appConfig'] as
					| { translatorModule?: string }
					| undefined;
				return config?.translatorModule === 'BergamotTranslator';
			}),
		{
			timeout: 15_000,
			description: `config translatorModule to be saved as "${BERGAMOT_TRANSLATOR_ID}"`,
		},
	);
};

export const waitForContentScriptRealm = async (
	page: Page,
	extension: Extension,
	timeout = 15_000,
) => {
	await waitFor(
		() =>
			page.extensionRealms().some((realm) => {
				const realmExtension = realm.extension();
				if (realmExtension) return realmExtension.id === extension.id;
				return realm.origin === `chrome-extension://${extension.id}`;
			}),
		{
			timeout,
			description: 'extension content script realm to appear in the page',
		},
	);
};

export const waitForContentScriptReady = async (
	extensionPage: Page,
	pageUrl: string,
	timeout = 15_000,
) => {
	await waitFor(
		() =>
			extensionPage.evaluate(async (targetUrl: string) => {
				const extensionGlobal = globalThis as unknown as {
					chrome?: {
						tabs?: {
							query(
								query: Record<string, unknown>,
							): Promise<{ id?: number; url?: string }[]>;
							sendMessage(tabId: number, message: unknown): Promise<unknown>;
						};
					};
				};

				const tabs = await extensionGlobal.chrome?.tabs?.query({});
				if (!tabs) return false;

				const tab = tabs.find((item) => item.url === targetUrl);
				if (!tab || tab.id === undefined) return false;

				try {
					const response = await extensionGlobal.chrome?.tabs?.sendMessage(tab.id, {
						action: 'ping',
					});
					return response === 'pong';
				} catch {
					return false;
				}
			}, pageUrl),
		{
			timeout,
			description: 'content script to respond to ping on the test page',
		},
	);
};

export const openPopupForPage = async (
	browser: Browser,
	extension: Extension,
	page: Page,
): Promise<Page> => {
	const popupUrl = `chrome-extension://${extension.id}/pages/popup/popup.html`;
	const findPopupTarget = () =>
		browser.waitForTarget(
			(target) =>
				(target.type() === 'page' || target.type() === 'other') &&
				target.url() === popupUrl,
			{ timeout: 10_000 },
		);

	const popupTargetPromise = findPopupTarget();
	await extension.triggerAction(page);

	let popupTarget: Target;
	try {
		popupTarget = await popupTargetPromise;
	} catch (error) {
		console.warn(
			`Popup target did not appear after triggerAction: ${String(error)}. ` +
				'Trying chrome.action.openPopup() from the service worker.',
		);

		const [serviceWorker] = extension.workers();
		if (serviceWorker === undefined) {
			throw error;
		}

		await serviceWorker.evaluate(async () => {
			const extensionGlobal = globalThis as unknown as {
				chrome?: { action?: { openPopup(): Promise<void> } };
			};
			await extensionGlobal.chrome?.action?.openPopup?.();
		});

		popupTarget = await findPopupTarget();
	}

	let popup: Page | null = null;
	if (popupTarget.type() === 'page') {
		popup = await popupTarget.page();
	}
	if (popup === null) {
		popup = await popupTarget.asPage();
	}

	return popup;
};

export const waitForPopupReady = async (popup: Page) => {
	await popup.waitForFunction(
		() => document.querySelector('.PageTranslator-TranslateButton') !== null,
		{ timeout: 20_000 },
	);
};

export const readPopupLanguageLabels = async (popup: Page): Promise<string[]> =>
	popup.evaluate(() =>
		Array.from(
			document.querySelectorAll(
				'.PageTranslator .LanguagePanel-Select button[role="listbox"]',
			),
		).map((element) => element.getAttribute('aria-label') ?? ''),
	);

export const readPopupCounters = async (
	popup: Page,
): Promise<Record<string, number | null>> =>
	popup.evaluate(() => {
		const counters: Record<string, number | null> = {};
		const elements = Array.from(
			document.querySelectorAll('.PageTranslator-Counter'),
		);

		for (const element of elements) {
			const label = (element.childNodes[0]?.textContent ?? '').trim();
			const valueText = (
				element.querySelector('.PageTranslator-CounterContent')?.textContent ?? ''
			).trim();
			const parsed = valueText === '' ? null : Number(valueText);

			if (label !== '') {
				counters[label] = parsed !== null && Number.isFinite(parsed) ? parsed : null;
			}
		}

		return counters;
	});

export const clickTranslatePage = async (popup: Page) => {
	const buttonHandle = await popup.waitForFunction(
		() => document.querySelector('.PageTranslator-TranslateButton'),
		{ timeout: 10_000 },
	);

	const button = buttonHandle.asElement();
	if (button === null) {
		throw new Error('Could not find the "Translate page" button in the popup.');
	}
	await clickElement(button, '"Translate page" button');
};

export const readPageText = (page: Page) =>
	page.evaluate(() => document.body.innerText);

/**
 * Waits until the oversized runtime message error shows up in collected logs.
 * Fails fast if the model download itself failed.
 */
export const waitForOversizedMessageError = async (
	collector: ExtensionLogCollector,
	timeout: number,
	onTimeout: () => Promise<string>,
): Promise<LogEntry> => {
	const startedAt = Date.now();

	for (;;) {
		const errorEntry = collector.findOversizedMessageError();
		if (errorEntry !== null) return errorEntry;

		const modelFetchFailure = collector.findEntry((entry) =>
			/(Could not fetch .* model|No model for '|bergamot\.s3\.amazonaws\.com)/i.test(
				entry.text,
			),
		);
		if (modelFetchFailure !== null) {
			throw new Error(
				'Model loading failed before the messaging error appeared.\n' +
					collector.format(),
			);
		}

		if (Date.now() - startedAt >= timeout) {
			throw new Error(
				`Timed out after ${timeout}ms waiting for the oversized runtime message error.\n` +
					(await onTimeout()),
			);
		}

		await new Promise((resolve) => setTimeout(resolve, 250));
	}
};

