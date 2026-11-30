/**
 * Trusted request adapters. These are intentionally separate from the UI's
 * extensible registry: unprivileged content cannot authorize new models, paths
 * or tensor shapes. Each adapter constructs an allowlisted wire payload.
 */
export class KokoroNativeAdapter {
	id = 'kokoro';
	validate(input) {
		if (!['initialize', 'run'].includes(input.operation)) throw new Error('Invalid speech operation');
		if (input.operation === 'run' && (!Array.isArray(input.ids) || input.ids.length < 2 || input.ids.length > 512
			|| input.ids.some(id => !Number.isInteger(id) || id < 0 || id > 177)
			|| !(input.style instanceof Float32Array) || input.style.length !== 256
			|| !input.style.every(Number.isFinite))) throw new Error('Invalid speech tensors');
		return { operation: input.operation, ids: input.ids, style: input.style };
	}
}

/** Shared validation for Sherpa's streamed native ABI; subclasses own phonemes. */
class NativeStreamAdapter {
	constructor(id, nativeID, speakers) { this.id = id; this.nativeID = nativeID; this.speakers = speakers; }
	preparePoints() { return undefined; }
	validate(input) {
		const { operation, text, voice } = input;
		if (!['initialize', 'start', 'read', 'cancel'].includes(operation)) throw new Error('Invalid offline speech operation');
		let points;
		if (operation === 'start') {
			if (typeof text !== 'string' || !text.trim() || text.length > 50000 || !Number.isInteger(voice)
				|| voice < 0 || voice >= this.speakers) throw new Error('Invalid offline speech input');
			points = this.preparePoints(input.points);
		}
		return { engine: this.id, operation, text, voice, points };
	}
}

/** Kitten accepts bounded Unicode phonemes produced by the bundled phonemizer. */
export class KittenNativeAdapter extends NativeStreamAdapter {
	constructor() { super('kitten', 0, 8); }
	preparePoints(points) {
		if (!Array.isArray(points) || !points.length || points.length > 4096
			|| points.some(point => !Number.isInteger(point) || point < 0 || point > 0x10FFFF)) {
			throw new Error('Invalid offline speech phonemes');
		}
		return points;
	}
}

/** Pocket tokenizes text internally; client-supplied phonemes are never forwarded. */
export class PocketNativeAdapter extends NativeStreamAdapter {
	constructor() { super('pocket', 1, 3); }
}
