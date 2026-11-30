import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

/** Exercise the real worker retry path with deterministic native provider faults. */
function worker(delivered) {
	const context = vm.createContext({ self: {}, Float32Array, Error,
		ctypes: { float: { ptr: () => ({ address() { return this; } }) }, int: () => ({ address() { return this; } }) } });
	vm.runInContext(readFileSync(new URL('../../resource/offline-tts/native-worker.js', import.meta.url), 'utf8'), context);
	vm.runInContext(`
		backend = 'coreml-automatic'; session = { isNull: () => false };
		configuration = { root: '/trusted', threads: 4 }; engineID = 1;
		lastInput = { text: 'A complete sentence.', voice: 0 }; deliveredSamples = ${delivered};
		globalThis.retries = 0;
		api = { read: () => -1, error: () => ({ readString: () => 'Unsupported CoreML graph' }),
			destroy() {}, create: () => ({ isNull: () => false }),
			start() { retries++; return 0; } };
	`, context);
	return context;
}
test('unsupported first CoreML inference retries once on CPU before emitting audio', () => {
	const context = worker(0);
	const result = vm.runInContext('readChunk()', context);
	assert.equal(result.waiting, true);
	assert.equal(result.backend, 'native-cpu');
	assert.equal(context.retries, 1);
	assert.throws(() => vm.runInContext('readChunk()', context), /Unsupported CoreML/);
});
test('provider failures after partial audio never replay already-spoken text', () => {
	const context = worker(24000);
	assert.throws(() => vm.runInContext('readChunk()', context), /Unsupported CoreML/);
	assert.equal(context.retries, 0);
});
