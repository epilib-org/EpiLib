import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../../resource/kokoro/native-worker.js', import.meta.url), 'utf8');

/** Model-session creation is injected; the actual native worker selects policy. */
function backendFixture({ appleSilicon, failures = [], runFailures = [] }) {
	const attempts = [], messages = [];
	let destroyed = 0;
	let activeMode;
	const pointer = () => ({ values: [], address() { return this; } });
	pointer.ptr = {};
	const integer = () => ({ value: 0, address() { return this; } });
	const array = _size => values => values;
	const context = vm.createContext({
		Float32Array, Number, Array, Error,
		self: { postMessage: message => messages.push(message), close() {} },
		ctypes: { default_abi: {}, voidptr_t: {}, int: integer, char: { ptr: {} }, int64_t: { ptr: {}, array },
			float: { ptr: pointer, array }, void_t: {}, cast: output => ({ contents: output.values }),
			open() { return { close() {}, declare(name) {
				if (name.endsWith('_create')) return (_path, mode, threads) => {
					activeMode = mode; attempts.push({ mode, threads }); return { isNull: () => failures.includes(mode) };
				};
				if (name.endsWith('_run')) return (_session, _ids, _length, _style, output, count) => {
					if (runFailures.includes(activeMode)) return 1;
					output.values = [0, 0.2, -0.2]; count.value = 3; return 0;
				};
				if (name.endsWith('_error')) return () => ({ readString: () => 'Provider unavailable' });
				if (name.endsWith('_destroy')) return () => destroyed++;
				return () => {};
			} }; }
		}
	});
	vm.runInContext(source, context);
	context.self.onmessage({ data: { id: 1, operation: 'initialize', configuration: {
		appleSilicon, threads: 4, libraryPath: '/bundled/library', modelPath: '/bundled/model'
	} } });
	return { context, attempts, messages, destroyed: () => destroyed };
}

test('Apple Silicon prefers Neural Engine and does not construct fallback sessions eagerly', () => {
	const f = backendFixture({ appleSilicon: true });
	assert.deepEqual(f.attempts, [{ mode: 1, threads: 4 }]);
	assert.equal(f.messages[0].result.backend, 'coreml-neural-engine');
	f.context.self.onmessage({ data: { id: 2, operation: 'initialize' } });
	assert.equal(f.attempts.length, 1, 'Initialization must reuse the loaded model');
	f.context.self.onmessage({ data: { operation: 'close' } });
	assert.equal(f.destroyed(), 1);
});

test('Neural Engine failure tries GPU, and GPU failure tries threaded CPU', () => {
	const gpu = backendFixture({ appleSilicon: true, failures: [1] });
	assert.equal(gpu.messages[0].result.backend, 'coreml-gpu');
	const cpu = backendFixture({ appleSilicon: true, failures: [1, 2] });
	assert.deepEqual(cpu.attempts.map(a => a.mode), [1, 2, 0]);
	assert.equal(cpu.messages[0].result.backend, 'native-cpu');
	assert.equal(cpu.messages[0].result.threads, 4);
});

test('Intel Macs skip nonexistent Neural Engine and failures are reported honestly', () => {
	const intel = backendFixture({ appleSilicon: false });
	assert.deepEqual(intel.attempts.map(a => a.mode), [2]);
	const unavailable = backendFixture({ appleSilicon: true, failures: [1, 2, 0] });
	assert.match(unavailable.messages[0].error, /unavailable/);
	assert.equal(unavailable.messages[0].result, undefined);
});

// An execution provider can accept a graph and still reject dynamic shapes at
// inference time. Repeat the exact chunk on the next backend, preserving words.
test('first-inference failure falls through GPU to CPU without losing the chunk', () => {
	const f = backendFixture({ appleSilicon: true, runFailures: [1, 2] });
	f.context.self.onmessage({ data: { id: 2, operation: 'run', ids: [0, 50, 0], style: new Float32Array(256) } });
	assert.deepEqual(f.attempts.map(a => a.mode), [1, 2, 0]);
	assert.equal(f.messages[1].result.backend, 'native-cpu');
	assert.equal(f.messages[1].result.audio.length, 3);
	assert.equal(f.destroyed(), 2, 'Failed sessions must be freed before fallback');
});
