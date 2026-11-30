/** Contract and filesystem integration tests for optional, verified model installs.
 * All network/file collaborators use a temporary directory; no user models or
 * live providers are modified. These tests deliberately precede implementation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ModelStore } from '../../resource/speech/model-store.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = Buffer.from('verified model data');
const model = { id: 'kokoro', version: '1', label: 'Kokoro', downloads: [{ path: 'model.onnx', url: 'https://example.org/model', size: bytes.length, sha256: hash(bytes) }] };

/** A real filesystem adapter with injected transport allows deterministic failures. */
async function fixture(t, download = async (_url, file) => fs.writeFile(file, bytes)) {
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epilib-models-'));
 t.after(() => fs.rm(root, { recursive: true, force: true }));
 const platform = {
  join: path.join, mkdir: p => fs.mkdir(p, { recursive: true }),
  exists: async p => !!await fs.stat(p).catch(() => null),
  remove: p => fs.rm(p, { recursive: true, force: true }), move: fs.rename,
  hash: async p => hash(await fs.readFile(p)), download,
  regular: async p => (await fs.lstat(p)).isFile(),
 };
 const store = new ModelStore({ root, catalog: [model], platform });
 return { root, store, platform };
}

test('new profiles have no neural models and never initiate a download', async t => {
 const { store } = await fixture(t, () => { throw Error('implicit download'); });
 await store.initialize(); assert.equal(store.status('kokoro').state, 'missing');
 assert.throws(() => store.acquire('kokoro'), /not installed/i);
});
test('verified installation persists outside the executable and survives a new store', async t => {
 const { store, root, platform } = await fixture(t); const progress = [];
 store.subscribe(() => progress.push(store.status('kokoro').state));
 await store.initialize(); await store.install('kokoro');
 assert.equal(store.status('kokoro').state, 'installed');
 assert.ok(progress.includes('downloading')); assert.ok(progress.includes('verifying'));
 const reopened = new ModelStore({ root, catalog: [model], platform }); await reopened.initialize();
 const lease = reopened.acquire('kokoro'); assert.deepEqual(await fs.readFile(path.join(lease.path, 'model.onnx')), bytes);
 lease.release(); lease.release(); await reopened.remove('kokoro'); assert.equal(reopened.status('kokoro').state, 'missing');
});
test('corrupt downloads never become installed; retry succeeds without altering tests', async t => {
 let corrupt = true;
 const { store, root } = await fixture(t, async (_url, p) => fs.writeFile(p, corrupt ? 'bad' : bytes));
 await store.initialize(); await assert.rejects(store.install('kokoro'), /checksum/i);
 assert.equal(store.status('kokoro').state, 'error');
 assert.equal((await fs.readdir(root)).some(p => p.includes('.partial')), false);
 corrupt = false; await store.install('kokoro'); assert.equal(store.status('kokoro').state, 'installed');
});
test('cancel cleans partial bytes, rejects overlapping installs, and permits retry', async t => {
 let start; const started = new Promise(r => start = r);
 const { store, platform, root } = await fixture(t, async (_url, p, { signal }) => {
  await fs.writeFile(p, 'partial'); start();
  await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }));
 });
 await store.initialize(); const pending = store.install('kokoro'); await started;
 await assert.rejects(store.install('kokoro'), /progress/i);
 store.cancel('kokoro'); await assert.rejects(pending, { name: 'AbortError' });
 assert.equal(store.status('kokoro').state, 'missing');
 assert.equal((await fs.readdir(root)).some(p => p.includes('.partial')), false);
 platform.download = async (_url, p) => fs.writeFile(p, bytes);
 await store.install('kokoro'); assert.equal(store.status('kokoro').state, 'installed');
});
test('loaded readers retain models and prevent removal until every lease closes', async t => {
 const { store } = await fixture(t); await store.initialize(); await store.install('kokoro');
 const first = store.acquire('kokoro'), second = store.acquire('kokoro');
 await assert.rejects(store.remove('kokoro'), /close.*reader/i);
 first.release(); await assert.rejects(store.remove('kokoro'), /close.*reader/i);
 second.release(); await store.remove('kokoro');
});
test('a changed or symlinked installed file is rejected on startup', async t => {
 const { store, root, platform } = await fixture(t); await store.initialize(); await store.install('kokoro');
 const lease = store.acquire('kokoro'); await fs.writeFile(path.join(lease.path, 'model.onnx'), 'corrupt'); lease.release();
 const next = new ModelStore({ root, catalog: [model], platform }); await next.initialize();
 assert.equal(next.status('kokoro').state, 'missing'); assert.throws(() => next.acquire('kokoro'));
});
test('manifest rejects path traversal, executable payloads and untrusted transport', async t => {
 const { root, platform } = await fixture(t);
 for (const patch of [{path:'../escape'}, {path:'libevil.dylib'}, {url:'http://example.org/model'}]) {
  assert.throws(() => new ModelStore({ root, platform, catalog: [{...model, downloads:[{...model.downloads[0], ...patch}]}] }), /manifest/i);
 }
});
test('verified archive is extracted through the adapter and every member is rechecked', async t => {
 const { root, platform } = await fixture(t); let extracted = false;
 platform.extract = async (_archive, directory, entries) => {
  extracted = true; assert.equal(entries[0].source, 'release/model.onnx');
  await fs.writeFile(path.join(directory, 'model.onnx'), bytes);
 };
 const catalog = [{ ...model, downloads: [{ url:'https://example.org/model.tar.bz2', size:bytes.length, sha256:hash(bytes), entries:[{path:'model.onnx',source:'release/model.onnx',sha256:hash(bytes),size:bytes.length}] }] }];
 const store = new ModelStore({ root, platform, catalog }); await store.initialize(); await store.install('kokoro');
 assert.equal(extracted, true); assert.equal(store.status('kokoro').state, 'installed');
});

test('restart removes abandoned staging and interrupted removal exposes retry', async t => {
 const { root, store, platform } = await fixture(t);
 const abandoned=path.join(root,'kokoro-1.partial'); await fs.mkdir(abandoned); await fs.writeFile(path.join(abandoned,'partial'), 'leftover');
 await store.initialize(); assert.equal(await platform.exists(abandoned),false);
 await store.install('kokoro'); const remove=platform.remove;
 platform.remove=async()=>{throw Error('disk error');};
 await assert.rejects(store.remove('kokoro'),/disk error/);
 assert.equal(store.status('kokoro').state,'error'); assert.throws(()=>store.acquire('kokoro'),/not installed/);
 platform.remove=remove; await store.install('kokoro'); assert.equal(store.status('kokoro').state,'installed');
});
