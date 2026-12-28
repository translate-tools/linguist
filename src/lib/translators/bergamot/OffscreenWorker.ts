import { offscreenWorkerApi } from '../../../requests/offscreen/offscreenWorker';
import {
	OffscreenWorkerContext,
	offscreenWorkerEventFactory,
} from '../../../requests/offscreen/offscreenWorker/offscreenWorkerEvent';

export class OffscreenWorker implements Worker {
	public onmessage: Worker['onmessage'] = null;
	public onmessageerror: Worker['onmessageerror'] = null;
	public onerror: Worker['onerror'] = null;

	private readonly workerId: Promise<string>;
	private readonly requestsHandlerCleanup;
	private readonly pending = new Map<
		number,
		{ timer: ReturnType<typeof setTimeout>; initializing: boolean }
	>();
	private terminated = false;

	constructor(url: string) {
		const context: OffscreenWorkerContext = {
			workerId: null,
			onMessage: (name, data) => {
				if (name !== 'message') {
					this.failAll(new Error('Bergamot worker failed'));
					this.terminate();
					return;
				}
				this.complete(data);
			},
		};

		this.requestsHandlerCleanup = offscreenWorkerEventFactory(context);
		this.workerId = Promise.resolve().then(async () => {
			const id = await offscreenWorkerApi.create({ url });
			if (!id) throw new Error('Could not create offscreen worker');
			context.workerId = id;
			return id;
		});
	}

	// TranslatorBacking settles its promises on a message carrying the request id.
	// Ignore duplicate and late replies after failure or timeout.
	private complete(data: { id: number; error?: { message: string } }) {
		const request = this.pending.get(data.id);
		if (!request) return;
		clearTimeout(request.timer);
		this.pending.delete(data.id);
		this.listeners.message?.forEach((listener) => listener({ data }));
		if (request.initializing && data.error) this.terminate();
	}

	private fail(id: number, error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		this.complete({ id, error: { message } });
	}

	private failAll(error: Error) {
		for (const id of this.pending.keys()) this.fail(id, error);
	}

	public postMessage(args: { id: number; name: string }) {
		const { id, name } = args;
		this.pending.set(id, {
			timer: setTimeout(() => {
				this.fail(id, new Error('Offscreen worker timed out'));
				// A late load could replace the native model constructed by a retry.
				if (name === 'loadTranslationModel') this.terminate();
			}, 30000),
			initializing: name === 'initialize',
		});
		if (this.terminated)
			return this.fail(id, new Error('Offscreen worker terminated'));
		this.workerId
			.then(async (workerId) => {
				if (!this.pending.has(id)) return;
				const delivered = await offscreenWorkerApi.postMessage({
					workerId,
					args,
				});
				if (delivered === false) {
					this.terminate();
				} else if (!delivered) {
					throw new Error('Offscreen worker did not accept the request');
				}
			})
			.catch((error) => this.fail(id, error));
	}

	private listeners: Record<string, Set<(...args: any[]) => any>> = {};
	public addEventListener: Worker['addEventListener'] = (
		eventName: string,
		callback: (...args: any) => any,
	) => {
		const listenersSet = this.listeners[eventName] ?? new Set();
		listenersSet.add(callback);

		this.listeners[eventName] = listenersSet;
	};

	public removeEventListener: Worker['removeEventListener'] = (
		eventName: string,
		callback: (...args: any) => any,
	) => {
		const listenersSet = this.listeners[eventName] ?? new Set();
		listenersSet.delete(callback);

		this.listeners[eventName] = listenersSet;
	};

	public terminate() {
		if (this.terminated) return;
		this.terminated = true;
		this.requestsHandlerCleanup();
		this.failAll(new Error('Offscreen worker terminated'));
		this.workerId
			.then((workerId) => offscreenWorkerApi.terminate({ workerId }))
			.catch(() => {
				// Creation may have failed or the offscreen document may already be gone.
			});
	}

	public dispatchEvent(_event: Event): boolean {
		throw new Error(
			'Method "dispatchEvent" is not implemented yet for OffscreenWorker',
		);
	}
}
