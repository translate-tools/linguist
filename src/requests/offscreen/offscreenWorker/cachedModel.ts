import type {
	LanguagesDirection,
	ModelBuffers,
} from '../../../../thirdparty/bergamot/src/types';
import { getFile, removeModelFile } from '../../backend/bergamot/data';

type Reference = { type: string; expectedSha256Hash: string };
type CachedModel = {
	model: Reference;
	shortlist: Reference;
	vocabs: Reference[];
	qualityModel: Reference | null;
	config: ModelBuffers['config'];
};

// Keep the identity of each file without modifying Bergamot's ArrayBuffers or
// retaining them after the backing releases a model.
const references = new WeakMap<ArrayBuffer, Reference>();

export function rememberFile(buffer: ArrayBuffer, reference: Reference) {
	references.set(buffer, reference);
}

function referenceFor(buffer: ArrayBuffer) {
	const ref = references.get(buffer);
	if (!ref) throw new Error('Uncached Bergamot model file');
	return ref;
}

export function describeModel(buffers: ModelBuffers): CachedModel {
	return {
		model: referenceFor(buffers.model),
		shortlist: referenceFor(buffers.shortlist),
		vocabs: buffers.vocabs.map(referenceFor),
		qualityModel: buffers.qualityModel && referenceFor(buffers.qualityModel),
		config: buffers.config,
	};
}

export async function matchesHash(buffer: ArrayBuffer, expectedSha256Hash: string) {
	const digest = await crypto.subtle.digest('SHA-256', buffer);
	return (
		Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('') === expectedSha256Hash
	);
}

export async function readModel(
	direction: LanguagesDirection,
	model: CachedModel,
): Promise<ModelBuffers> {
	const read = async ({ type, expectedSha256Hash }: Reference) => {
		const file = await getFile(
			{ direction, type, expectedSha256Hash },
			{ skipEmpty: true },
		);
		if (!file) throw new Error('Missing Bergamot model file: ' + type);
		if (!(await matchesHash(file.buffer, expectedSha256Hash))) {
			// Remove only the exact corrupt cache record, never a newer download.
			await removeModelFile(file.id);
			throw new Error('Corrupt Bergamot model file: ' + type);
		}
		return file.buffer;
	};

	return {
		model: await read(model.model),
		shortlist: await read(model.shortlist),
		vocabs: await Promise.all(model.vocabs.map(read)),
		qualityModel: model.qualityModel && (await read(model.qualityModel)),
		config: model.config,
	};
}
