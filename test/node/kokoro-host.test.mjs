import test from 'node:test';
import assert from 'node:assert/strict';
import { KokoroNativeHost } from '../../resource/kokoro/host.mjs';

/** Exercise the production privilege boundary using only a transport stand-in. */
function fixture() {
	const messages = [];
	const worker = { postMessage: message => messages.push(message), terminate() {} };
	const host = new KokoroNativeHost({ workerFactory: () => worker,
		configuration: { modelPath: '/bundled/model', threads: 4 } });
	return { host, worker, messages };
}

test('native host does not accept paths or executable operations from content', async () => {
	const { host, messages, worker } = fixture();
	await assert.rejects(host.request({ operation: 'shell' }), /operation/);
	await assert.rejects(host.request({ operation: 'run', ids: [999], style: [] }), /tensor/);
	assert.equal(messages.length, 0);
	const promise = host.request({ operation: 'initialize', configuration: { modelPath: '/untrusted/model' } });
	assert.equal(messages[0].configuration.modelPath, '/bundled/model');
	worker.onmessage({ data: { id: messages[0].id, result: { backend: 'native-cpu' } } });
	assert.equal((await promise).backend, 'native-cpu');
	host.close();
});

test('only explicit reader close disposes the host and rejects unfinished work', async () => {
	const { host, worker, messages } = fixture();
	const first = host.request({ operation: 'initialize' });
	worker.onmessage({ data: { id: messages[0].id, result: {} } }); await first;
	assert.equal(messages.filter(m => m.operation === 'close').length, 0);
	const pending = host.request({ operation: 'run', ids: [0, 50, 0], style: new Float32Array(256) });
	host.close(); host.close();
	await assert.rejects(pending, /closed/);
	assert.equal(messages.filter(m => m.operation === 'close').length, 1);
	await assert.rejects(host.request({ operation: 'initialize' }), /closed/);
});
