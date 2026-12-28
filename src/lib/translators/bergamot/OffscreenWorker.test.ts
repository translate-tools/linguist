import { createHash, webcrypto } from 'node:crypto';

import type { TranslationModel } from '../../../../thirdparty/bergamot/src/types';
import { BatchTranslator } from '../../../../thirdparty/bergamot/src/frontend/BatchTranslator';
import { TranslatorBacking } from '../../../../thirdparty/bergamot/src/frontend/TranslatorBacking';
import { addFile, getFile } from '../../../requests/backend/bergamot/data';
import { offscreenWorkerFactory } from '../../../requests/offscreen/offscreenWorker';
import * as cache from '../../../requests/offscreen/offscreenWorker/cachedModel';
import * as requests from '../../../requests/utils';

import { OffscreenWorker } from './OffscreenWorker';
import { TranslatorBackingWithCache } from './TranslatorBackingWithCache';

const direction = { from: 'en', to: 'uk' };
const config = { 'gemm-precision': 'int8shiftAll' };
const bytes = (n: number) => new Uint8Array(4096).fill(n).buffer;
const parts = ['model', 'lex', 'srcvocab', 'trgvocab', 'qualityModel'];
const files = Object.fromEntries(
	parts.map((type, i) => [
		type,
		{
			name: type,
			size: 4096,
			expectedSha256Hash: createHash('sha256')
				.update(new Uint8Array(bytes(i)))
				.digest('hex'),
		},
	]),
);
// The registry includes inline configuration alongside file entries.
const registry = [
	{ ...direction, files: { ...files, config } },
] as unknown as TranslationModel[];
class Backing extends TranslatorBackingWithCache {
	override async loadModelRegistry() {
		return registry;
	}
}

// Keep the real request handlers on both sides, crossing a JSON boundary like Chrome.
const handlers = new Map<string, Parameters<typeof requests.addRequestHandler>[1]>();
const messages: string[] = [];
let worker: TestWorker;
let rejectInitialization = false;
let autoReply = false;
class TestWorker extends EventTarget {
	received: any[] = [];
	constructor() {
		super();
		worker = this;
	}
	postMessage(data: any) {
		this.received.push(data);
		if (autoReply && data.name === 'hasTranslationModel') this.reply(data.id, true);
		if (autoReply && data.name === 'translate')
			this.reply(data.id, [{ target: { text: 'translated' } }]);
		if (data.name === 'initialize') {
			if (rejectInitialization)
				this.dispatchEvent(
					new MessageEvent('message', {
						data: {
							id: data.id,
							error: { message: 'WASM initialization failed' },
						},
					}),
				);
			else this.reply(data.id);
		}
	}
	reply(id: number, result?: unknown) {
		this.dispatchEvent(new MessageEvent('message', { data: { id, result } }));
	}
	terminate() {}
}
const send = async (action: string, data: any) => {
	const wire = JSON.stringify(data);
	if (action === 'offscreenWorker.postMessage') messages.push(wire);
	return handlers.get(action)!(JSON.parse(wire), {});
};

beforeAll(() => {
	vi.stubGlobal('crypto', webcrypto);
	vi.stubGlobal('Worker', TestWorker);
	vi.stubGlobal('navigator', { userAgent: 'Chrome' });
	vi.spyOn(requests, 'addRequestHandler').mockImplementation((name, handler) => {
		handlers.set(name, handler);
		return () => {
			handlers.delete(name);
		};
	});
	vi.stubGlobal('location', { href: 'chrome-extension://test/offscreen.html' });
	offscreenWorkerFactory();
	vi.stubGlobal('location', { href: 'chrome-extension://test/background-script.js' });
});
beforeEach(() => {
	messages.length = 0;
	vi.spyOn(requests, 'sendBackgroundRequest').mockImplementation(send);
});

afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

test('a model crosses the extension boundary as references and reaches WASM with both vocabs intact', async () => {
	const backing = new Backing({ workerUrl: 'test' });
	vi.spyOn(backing, 'fetch').mockImplementation(async (name) =>
		bytes(parts.indexOf(name)),
	);
	const model = await backing.getTranslationModel(direction);
	const { exports, worker: proxy } = await backing.loadWorker();
	const ready = exports.loadTranslationModel(direction, model);
	await vi.waitFor(() => expect(worker.received.length).toBe(2));
	const load = worker.received[1];
	worker.reply(load.id);
	await ready;
	proxy.terminate();
	expect(load.args).toEqual([
		direction,
		{
			model: bytes(0),
			shortlist: bytes(1),
			vocabs: [bytes(2), bytes(3)],
			qualityModel: bytes(4),
			config: { ...config, 'skip-cost': false },
		},
	]);
	expect(messages[1].length).toBeLessThan(1500);
});

class TestBacking extends TranslatorBacking {
	override async loadModelRegistry() {
		return [];
	}
	protected override createWorker = (url: string) => new OffscreenWorker(url);
}

test('rejects a failed send and allows the next RPC to finish', async () => {
	const { exports, worker: proxy } = await new TestBacking({
		workerUrl: 'test',
	}).loadWorker();
	vi.mocked(requests.sendBackgroundRequest).mockRejectedValueOnce(
		new Error('delivery failed'),
	);
	await expect(exports.hasTranslationModel(direction)).rejects.toThrow(
		'delivery failed',
	);
	const next = exports.hasTranslationModel(direction);
	await vi.waitFor(() => expect(worker.received).toHaveLength(2));
	worker.reply(worker.received[1].id, true);
	await expect(next).resolves.toBe(true);
	proxy.terminate();
}, 1500);

test('expires a lost response and ignores its late reply while a new call is pending', async () => {
	const { exports, worker: proxy } = await new TestBacking({
		workerUrl: 'test',
	}).loadWorker();
	vi.useFakeTimers();
	try {
		const lost = exports.hasTranslationModel(direction);
		const rejected = expect(lost).rejects.toThrow(/timed out/i);
		await vi.advanceTimersByTimeAsync(61000);
		await rejected;
		const next = exports.hasTranslationModel(direction);
		await vi.advanceTimersByTimeAsync(1);
		worker.reply(worker.received[1].id, false);
		worker.reply(worker.received[2].id, true);
		await expect(next).resolves.toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		proxy.terminate();
		vi.useRealTimers();
	}
}, 1500);
test('rejects a failed initialization and releases the offscreen listener', async () => {
	vi.mocked(requests.sendBackgroundRequest).mockRejectedValueOnce(
		new Error('unavailable'),
	);
	await expect(new TestBacking({ workerUrl: 'test' }).loadWorker()).rejects.toThrow(
		'unavailable',
	);
	expect(handlers.has('offscreenWorker.event')).toBe(false);
});

test('rejects an invalid download before it can poison the model cache', async () => {
	const backing = new Backing({ workerUrl: 'test' });
	const bad = { from: 'de', to: 'en' };
	vi.spyOn(backing, 'fetch').mockResolvedValue(bytes(99));
	await expect(backing.getModelFile('model', files.model, bad)).rejects.toThrow();
	expect(await getFile({ direction: bad, type: 'model' })).toBeNull();
});

test('a corrupt file never reaches WASM and can be retrieved again', async () => {
	const pair = { from: 'fr', to: 'en' };
	const local = new (class extends Backing {
		override async loadModelRegistry() {
			return [{ ...registry[0], ...pair }];
		}
	})({ workerUrl: 'test' });
	await addFile({
		...files.model,
		direction: pair,
		type: 'model',
		buffer: bytes(88),
		timestamp: 2,
	});
	vi.spyOn(local, 'fetch').mockImplementation(async (name) =>
		bytes(parts.indexOf(name)),
	);
	const { exports, worker: proxy } = await local.loadWorker();
	const load = async () =>
		exports.loadTranslationModel(pair, await local.getTranslationModel(pair));
	await expect(load()).rejects.toThrow(/corrupt/i);
	expect(worker.received).toHaveLength(1);
	const retry = load();
	await vi.waitFor(() => expect(worker.received).toHaveLength(2));
	worker.reply(worker.received[1].id);
	await retry;
	expect(worker.received[1].args[1].model).toEqual(bytes(0));
	proxy.terminate();
});

test('a negative initialization reply disposes the worker and its listener', async () => {
	rejectInitialization = true;
	try {
		await expect(new TestBacking({ workerUrl: 'test' }).loadWorker()).rejects.toThrow(
			'WASM initialization failed',
		);
		expect(handlers.has('offscreenWorker.event')).toBe(false);
	} finally {
		rejectInitialization = false;
	}
});

test('rejects a missing cache entry without passing partial buffers to the worker', async () => {
	const local = new Backing({ workerUrl: 'test' });
	vi.spyOn(local, 'fetch').mockImplementation(async (name) =>
		bytes(parts.indexOf(name)),
	);
	const model = await local.getTranslationModel(direction);
	const { exports, worker: proxy } = await local.loadWorker();
	await expect(
		exports.loadTranslationModel({ from: 'xx', to: 'yy' }, model),
	).rejects.toThrow(/missing/i);
	expect(worker.received).toHaveLength(1);
	proxy.terminate();
});

test('a stalled model download is aborted, including while reading the body', async () => {
	const backing = new Backing({ workerUrl: 'test' });
	vi.useFakeTimers();
	const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
		async (_input, options) =>
			({
				ok: true,
				arrayBuffer: () =>
					new Promise<ArrayBuffer>((_resolve, reject) => {
						options?.signal?.addEventListener('abort', () =>
							reject(new Error('aborted')),
						);
					}),
			}) as Response,
	);
	try {
		const check = expect(backing.fetch('model', '')).rejects.toThrow(/abort/i);
		await vi.advanceTimersByTimeAsync(61000);
		await check;
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		fetchSpy.mockRestore();
		vi.useRealTimers();
	}
}, 1500);

test('a synchronous transport failure and a worker error release their own pending requests', async () => {
	const { exports, worker: proxy } = await new TestBacking({
		workerUrl: 'test',
	}).loadWorker();
	vi.mocked(requests.sendBackgroundRequest).mockImplementationOnce(() => {
		throw new TypeError('send failed');
	});
	await expect(exports.hasTranslationModel(direction)).rejects.toThrow('send failed');
	const next = exports.hasTranslationModel(direction);
	await vi.waitFor(() => expect(worker.received).toHaveLength(2));
	worker.dispatchEvent(new Event('error'));
	await expect(next).rejects.toThrow(/worker failed/i);
	proxy.terminate();
});

test('overlapping retries share the pending file download', async () => {
	const local = new Backing({ workerUrl: 'test' });
	const pair = { from: 'cs', to: 'en' };
	let release!: (buf: ArrayBuffer) => void;
	const delayed = new Promise<ArrayBuffer>((ok) => {
		release = ok;
	});
	const fetchFile = vi.spyOn(local, 'fetch').mockReturnValue(delayed);
	const loads = Array.from({ length: 3 }, () =>
		local.getModelFile('model', files.model, pair),
	);
	await vi.waitFor(() => expect(fetchFile).toHaveBeenCalled());
	release(bytes(0));
	const results = await Promise.all(loads);
	expect(results.map((result) => result[1])).toEqual([bytes(0), bytes(0), bytes(0)]);
	expect(fetchFile).toHaveBeenCalledTimes(1);
});

test('missing chunks are a cache miss, not a permanent failure', async () => {
	const pair = { from: 'en', to: 'fr' };
	await addFile({
		...files.model,
		direction: pair,
		type: 'model',
		buffer: new ArrayBuffer(0),
		timestamp: 3,
	});
	const local = new Backing({ workerUrl: 'test' });
	vi.spyOn(local, 'fetch').mockResolvedValue(bytes(0));
	for (let attempt = 0; attempt < 2; attempt++) {
		const [, buffer] = await local.getModelFile('model', files.model, pair);
		expect(buffer).toEqual(bytes(0));
	}
});

test('the next batch gets a new worker if the offscreen frame has restarted', async () => {
	const local = new Backing({ workerUrl: 'test' });
	const batch = new BatchTranslator(local);
	const request = { ...direction, text: 'test', html: false, priority: 0 };
	autoReply = true;
	try {
		await expect(batch.translate(request)).resolves.toMatchObject({
			target: { text: 'translated' },
		});
		vi.stubGlobal('location', { href: 'chrome-extension://test/offscreen.html' });
		offscreenWorkerFactory();
		vi.stubGlobal('location', {
			href: 'chrome-extension://test/background-script.js',
		});
		await expect(batch.translate(request)).rejects.toThrow();
		await expect(batch.translate(request)).resolves.toMatchObject({
			target: { text: 'translated' },
		});
	} finally {
		autoReply = false;
		await batch.delete();
	}
}, 2000);

test('a timed-out model load discards the worker before a late cache read and retry', async () => {
	const local = new Backing({ workerUrl: 'test' });
	vi.spyOn(local, 'fetch').mockImplementation(async (name) =>
		bytes(parts.indexOf(name)),
	);
	const batch = new BatchTranslator(local);
	const request = { ...direction, text: 'test', html: false, priority: 0 };
	const read = cache.readModel;
	let release!: () => void;
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	const slowRead = vi
		.spyOn(cache, 'readModel')
		.mockImplementationOnce(async (...args) => {
			const model = await read(...args);
			await blocked;
			return model;
		});
	const sendMessage = TestWorker.prototype.postMessage;
	const post = vi
		.spyOn(TestWorker.prototype, 'postMessage')
		.mockImplementation(function (this: TestWorker, data) {
			sendMessage.call(this, data);
			if (data.name === 'hasTranslationModel') this.reply(data.id, false);
			if (data.name === 'loadTranslationModel') this.reply(data.id);
			if (data.name === 'translate')
				this.reply(data.id, [{ target: { text: 'translated' } }]);
		});
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		const failure = expect(batch.translate(request)).rejects.toThrow(/timed out/i);
		await vi.waitFor(() => expect(slowRead).toHaveBeenCalled());
		const stale = worker;
		const terminate = vi.spyOn(stale, 'terminate');
		await vi.advanceTimersByTimeAsync(30000);
		await failure;
		expect(vi.getTimerCount()).toBe(0);
		vi.useRealTimers();
		await expect(batch.translate(request)).resolves.toMatchObject({
			target: { text: 'translated' },
		});
		release();
		await slowRead.mock.results[0].value;
		await new Promise((resolve) => setTimeout(resolve, 0));
		const loads = (target: TestWorker) =>
			target.received.filter(({ name }) => name === 'loadTranslationModel');
		expect(loads(stale)).toHaveLength(0);
		expect(terminate).toHaveBeenCalledTimes(1);
		expect(worker).not.toBe(stale);
		expect(loads(worker)).toHaveLength(1);
	} finally {
		vi.useRealTimers();
		release();
		post.mockRestore();
		slowRead.mockRestore();
		await batch.delete();
	}
}, 3000);
