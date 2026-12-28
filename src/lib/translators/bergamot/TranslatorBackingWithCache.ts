import browser from 'webextension-polyfill';

import { TranslatorBacking } from '../../../../thirdparty/bergamot/src/frontend/TranslatorBacking';
import {
	LanguagesDirection,
	TranslationModel,
	TranslationModelFileReference,
} from '../../../../thirdparty/bergamot/src/types';
import { addBergamotFile } from '../../../requests/backend/bergamot/addBergamotFile';
import { addFile, getFile } from '../../../requests/backend/bergamot/data';
import { getBergamotFile } from '../../../requests/backend/bergamot/getBergamotFile';
import {
	matchesHash,
	rememberFile,
} from '../../../requests/offscreen/offscreenWorker/cachedModel';
import { isChromium } from '../../browser';

import { OffscreenWorker } from './OffscreenWorker';

export class TranslatorBackingWithCache extends TranslatorBacking {
	private readonly backingStorageName = 'bergamotBacking';

	async loadModelRegistry(): Promise<TranslationModel[]> {
		// TODO: return cache only when fetch failed
		const { [this.backingStorageName]: dataFromStorage } =
			await browser.storage.local.get(this.backingStorageName);
		if (dataFromStorage) {
			return dataFromStorage;
		}

		const modelRegistry = await super.loadModelRegistry();

		// Write data
		await browser.storage.local.set({ [this.backingStorageName]: modelRegistry });

		return modelRegistry;
	}

	// Chromium has its own persistent cache. Keeping a second, permanent copy
	// here prevents retrying a cache miss or a rejected file after dispatch.
	override getTranslationModel(direction: LanguagesDirection) {
		return isChromium()
			? this.loadTranslationModel(direction)
			: super.getTranslationModel(direction);
	}

	// Keep the timeout active until the response body has been consumed.
	override async fetch(url: string, checksum: string) {
		if (!isChromium()) return super.fetch(url, checksum);
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 60000);
		try {
			const response = await fetch(url, {
				credentials: 'omit',
				signal: controller.signal,
			});
			if (!response.ok)
				throw new Error('Bergamot download failed: ' + response.status);
			return await response.arrayBuffer();
		} finally {
			clearTimeout(timeout);
		}
	}

	private readonly downloads = new Map<
		string,
		Promise<readonly [string, ArrayBuffer | null]>
	>();

	override async getModelFile(
		part: string,
		file: TranslationModelFileReference,
		direction: LanguagesDirection,
	) {
		if (!isChromium()) return this.loadFile(part, file, direction);
		if (!file?.name) return [part, null] as const;
		const key = JSON.stringify([
			direction.from,
			direction.to,
			part,
			file.expectedSha256Hash,
		]);
		const current = this.downloads.get(key);
		if (current) return current;
		const task = this.loadFile(part, file, direction).finally(() =>
			this.downloads.delete(key),
		);
		this.downloads.set(key, task);
		return task;
	}

	private async loadFile(
		part: string,
		file: TranslationModelFileReference,
		direction: LanguagesDirection,
	) {
		const reference = { type: part, expectedSha256Hash: file.expectedSha256Hash };
		// Try get from cache
		const search = { ...reference, direction };
		const cachedData = isChromium()
			? await getFile(search, { skipEmpty: true })
			: await getBergamotFile(search);
		if (cachedData !== null) {
			if (isChromium()) rememberFile(cachedData.buffer, reference);
			return [part, cachedData.buffer] as const;
		}

		// Load data
		const result = await super.getModelFile(part, file, direction);

		// Write cache
		const buffer = result[1];
		if (buffer !== null) {
			if (isChromium() && !(await matchesHash(buffer, file.expectedSha256Hash))) {
				throw new Error('Invalid Bergamot download: ' + part);
			}
			const entry = { ...search, name: file.name, buffer };
			if (isChromium()) {
				await addFile({ ...entry, timestamp: Date.now() });
				rememberFile(buffer, reference);
			} else {
				await addBergamotFile(entry);
			}
		}

		return result;
	}

	protected createWorker = (url: string): Worker => {
		if (isChromium()) {
			return new OffscreenWorker(url);
		} else {
			return new Worker(url);
		}
	};
}
