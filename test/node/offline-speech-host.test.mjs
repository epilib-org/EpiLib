import test from 'node:test';
import assert from 'node:assert/strict';
const { OfflineSpeechHost } = await import('../../resource/offline-tts/host.mjs');

/** Fake only the worker boundary; production validation and ownership run intact. */
function fixture() {
	const workers = [];
	const host = new OfflineSpeechHost({ configuration: { root: '/trusted/app', threads: 4 }, workerFactory() {
		const worker = { messages: [], postMessage(message) { this.messages.push(message); } };
		workers.push(worker); return worker;
	} });
	return { host, workers };
}

test('catalogs allocate no models and unsupported engines/requests never create a worker', async () => {
	const { host, workers } = fixture();
	assert.equal(host.hasModel, false);
	for (const request of [{ engine: '../../other', operation: 'initialize' },
		{ engine: 'kitten', operation: 'shell' }, { engine: 'pocket', operation: 'start', text: 'test', voice: 99 },
		{ engine: 'kitten', operation: 'start', text: 'test', voice: 0, points: [-1] }]) {
		await assert.rejects(host.request(request));
	}
	assert.equal(workers.length, 0);
});

test('engines use independent workers with host-owned paths and correlated responses', async () => {
	const { host, workers } = fixture();
	const a = host.request({ engine: 'kitten', operation: 'initialize', configuration: { root: '/evil' } });
	const b = host.request({ engine: 'pocket', operation: 'initialize' });
	assert.equal(workers.length, 2);
	for (const worker of workers) {
		const message = worker.messages[0];
		assert.equal(message.configuration.root, '/trusted/app');
		worker.onmessage({ data: { id: message.id, result: { backend: 'native-cpu' } } });
	}
	await Promise.all([a, b]);
	assert.equal(host.hasModel, true);
	host.close();
	assert.equal(host.hasModel, false);
	assert.ok(workers.every(worker => worker.messages.at(-1).operation === 'close'));
});

test('closing rejects pending requests and prevents resurrection by late replies', async () => {
	const { host, workers } = fixture();
	const promise = host.request({ engine: 'pocket', operation: 'initialize' });
	host.close();
	await assert.rejects(promise, /closed/i);
	workers[0].onmessage({ data: { id: 1, result: {} } });
	await assert.rejects(host.request({ engine: 'pocket', operation: 'initialize' }), /closed/i);
});
