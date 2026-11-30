import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerTransport } from '../../resource/speech/worker-transport.mjs';

/** Test the real broker with fake endpoints; no native library is loaded. */
function fixture() {
 const workers = [];
 const transport = new WorkerTransport({ workerFactory() {
  const worker = { messages: [], terminated: false, postMessage(data) { this.messages.push(data); }, terminate() { this.terminated = true; } };
  workers.push(worker); return worker;
 }, maxPending: 2 });
 return { transport, workers };
}

test('reply correlation is scoped to the engine and late replies cannot settle another model', async () => {
 const { transport, workers } = fixture();
 const a = transport.request('a', { operation: 'initialize' });
 const b = transport.request('b', { operation: 'initialize' });
 let resolved = false; b.then(() => { resolved = true; });
 workers[0].onmessage({ data: { id: workers[1].messages[0].id, result: 'wrong' } });
 await Promise.resolve(); assert.equal(resolved, false);
 workers[0].onmessage({ data: { id: workers[0].messages[0].id, result: 'a' } });
 workers[1].onmessage({ data: { id: workers[1].messages[0].id, result: 'b' } });
 assert.deepEqual(await Promise.all([a, b]), ['a', 'b']); transport.close();
});

test('one worker failure rejects only its requests and leaves other engines reusable', async () => {
 const { transport, workers } = fixture();
 const a = transport.request('a', {}), b = transport.request('b', {});
 workers[0].onerror({ preventDefault() {} });
 await assert.rejects(a, /worker/i);
 assert.equal(workers[1].terminated, false);
 workers[1].onmessage({ data: { id: workers[1].messages[0].id, result: 'ok' } });
 assert.equal(await b, 'ok'); transport.close();
});

test('send failure clears pending work; close is idempotent and cannot revive a model', async () => {
 const { transport, workers } = fixture();
 const first = transport.request('a', {});
 workers[0].postMessage = () => { throw new Error('Detached worker'); };
 const second = transport.request('a', {});
 await assert.rejects(first, /Detached/); await assert.rejects(second, /Detached/);
 assert.equal(transport.pending.size, 0); assert.equal(transport.workers.size, 0);
 transport.close(); transport.close();
 await assert.rejects(transport.request('a', {}), /closed/i);
});

test('bounded requests are rejected before allocation and shutdown settles every promise', async () => {
 const { transport } = fixture();
 const a = transport.request('a', {}), b = transport.request('a', {});
 await assert.rejects(transport.request('b', {}), /full/i);
 assert.equal(transport.workers.size, 1);
 transport.close();
 await assert.rejects(a, /closed/i); await assert.rejects(b, /closed/i);
 assert.equal(transport.pending.size, 0);
});
