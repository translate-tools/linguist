import { serialize, unserialize } from '../../../lib/serializer';
import { buildBackendRequest } from '../../utils/requestBuilder';

import { describeModel, readModel } from './cachedModel';
import { sendEventToOffscreenWorker } from './offscreenWorkerEvent';

type OffscreenWorkerContext = {
	workers: Map<string, Worker>;
};

const offscreenWorkerCreate = buildBackendRequest<
	{ url: string },
	string,
	OffscreenWorkerContext
>('offscreenWorker.create', {
	factoryHandler:
		({ workers }) =>
		async ({ url }) => {
			const workerId = crypto.randomUUID();
			const worker = new Worker(url);

			workers.set(workerId, worker);

			(['message', 'error', 'messageerror'] as const).forEach((eventName) => {
				worker.addEventListener(eventName, (event) => {
					sendEventToOffscreenWorker({
						workerId,
						name: eventName,
						data: 'data' in event ? event.data : null,
					}).catch(() => {
						// The sender may be gone. A live sender has a per-request timeout.
					});
				});
			});

			return workerId;
		},
});

const offscreenWorkerTerminate = buildBackendRequest<
	{ workerId: string },
	void,
	OffscreenWorkerContext
>('offscreenWorker.terminate', {
	factoryHandler:
		({ workers }) =>
		async ({ workerId }) => {
			const worker = workers.get(workerId);
			if (!worker) {
				throw new Error(`Not found worker "${workerId}"`);
			}

			worker.terminate();
			workers.delete(workerId);
		},
});

const offscreenWorkerPostMessage = buildBackendRequest<
	{ workerId: string; args: any },
	boolean | undefined,
	OffscreenWorkerContext
>('offscreenWorker.postMessage', {
	factoryHandler:
		({ workers }) =>
		async ({ workerId, args }) => {
			const worker = workers.get(workerId);
			if (!worker) return false;

			if (args.name === 'loadTranslationModel') {
				const [direction, descriptor] = args.args;
				const model = await readModel(direction, descriptor);
				if (workers.get(workerId) !== worker) return false;
				worker.postMessage({ ...args, args: [direction, model] }, [
					model.model,
					model.shortlist,
					...model.vocabs,
					...(model.qualityModel ? [model.qualityModel] : []),
				]);
			} else {
				worker.postMessage(unserialize(args));
			}
			return true;
		},
});

export const offscreenWorkerApi = {
	create: offscreenWorkerCreate[1],
	terminate: offscreenWorkerTerminate[1],
	postMessage: ({ workerId, args }: { workerId: string; args: any }) => {
		const postMessage = offscreenWorkerPostMessage[1];
		if (args.name === 'loadTranslationModel') {
			const [direction, buffers] = args.args;
			return postMessage({
				workerId,
				args: { ...args, args: [direction, describeModel(buffers)] },
			});
		}
		return postMessage({
			workerId,
			args: serialize(args),
		});
	},
};

export const offscreenWorkerFactory = () => {
	const workers = new Map<string, Worker>();

	[offscreenWorkerCreate, offscreenWorkerTerminate, offscreenWorkerPostMessage].forEach(
		([apiFactory]) => apiFactory({ workers }),
	);
};
