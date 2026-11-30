/**
 * Optional speech-model lifecycle, independent of Gecko, UI and native inference.
 * The catalog is trusted application code. Platform collaborators own IO and
 * transport; this class owns validation, cancellation, atomic publication and
 * reader leases. Only explicit install() calls contact a network.
 */
export class ModelStore {
 #catalog; #platform; #root; #status = new Map(); #jobs = new Map();
 #installed = new Map(); #leases = new Map(); #listeners = new Set();
 constructor({ root, catalog, platform }) {
  this.#root = root; this.#platform = platform;
  this.#catalog = new Map(catalog.map(model => {
   validateModel(model); return [model.id, model];
  }));
  for (const model of catalog) this.#status.set(model.id, { state:'missing', received:0, total:model.downloads.reduce((n,d) => n+d.size,0) });
 }
 /** Immutable snapshots prevent UI callers from changing the installer state. */
 get catalog() { return [...this.#catalog.values()]; }
 status(id) { this.#model(id); return { ...this.#status.get(id), inUse: (this.#leases.get(id) || 0) > 0 }; }
 subscribe(listener) { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
 #emit(id, patch) {
  this.#status.set(id, { ...this.#status.get(id), ...patch });
  // A stale/closing preferences window must not break an ongoing installation.
  for (const listener of this.#listeners) { try { listener(id); } catch {} }
 }
 #model(id) { const model = this.#catalog.get(id); if (!model) throw Error('Unknown speech model'); return model; }
 /** Read-only trusted location; callers needing lifetime protection use acquire(). */
 location(id) { this.#model(id); return this.#installed.get(id) || null; }
 #path(model) { return this.#platform.join(this.#root, `${model.id}-${model.version}`); }
 /** Verify existing files once per process, including non-symlink file type. */
 async initialize() {
  await this.#platform.mkdir(this.#root);
  for (const model of this.catalog) {
   const directory = this.#path(model);
   await this.#platform.remove(`${directory}.partial`);
   if (await this.#verify(model, directory).catch(() => false)) {
    this.#installed.set(model.id, directory); this.#emit(model.id, { state:'installed' });
   }
  }
 }
 /** All required payloads are hashed, not merely the archive or an install marker. */
 async #verify(model, directory) {
  for (const entry of model.downloads.flatMap(d => d.entries || [d])) {
   const file = this.#platform.join(directory, entry.path);
   if (!await this.#platform.regular(file) || await this.#platform.hash(file) !== entry.sha256) return false;
  }
  return true;
 }
 /**
  * Download sequentially into a private staging directory. Verification precedes
  * archive extraction, and every extracted member is verified before one rename
  * publishes the complete model. Cancel/error always removes staging bytes.
  * A duplicate call fails instead of creating competing writers.
  */
 async install(id) {
  const model = this.#model(id), p = this.#platform;
  if (this.#jobs.has(id)) throw Error('Model operation already in progress');
  if (this.#installed.has(id)) return;
  const controller = new AbortController(); this.#jobs.set(id, controller);
  const stage = p.join(this.#root, `${id}-${model.version}.partial`);
  const check = () => { if (controller.signal.aborted) throw new DOMException('Download cancelled', 'AbortError'); };
  try {
   await p.remove(stage); await p.mkdir(stage);
   let received = 0;
   this.#emit(id, { state:'downloading', received, error:null });
   for (const [index, download] of model.downloads.entries()) {
    check(); const target = p.join(stage, download.entries ? `archive-${index}.tar.bz2` : download.path);
    const separator = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
    await p.mkdir(target.slice(0, separator));
    await p.download(download.url, target, { signal:controller.signal, size:download.size,
     onProgress: count => this.#emit(id, { state:'downloading', received:received+count }) });
    check(); this.#emit(id, { state:'verifying' });
    if (await p.hash(target) !== download.sha256) throw Error(`Model checksum mismatch: ${model.label}`);
    if (download.entries) {
     await p.extract(target, stage, download.entries); await p.remove(target);
    }
    received += download.size; this.#emit(id, { received });
   }
   check(); if (!await this.#verify(model, stage)) throw Error('Model file checksum mismatch');
   check(); const destination = this.#path(model);
   // Only corrupt/incomplete versions reach this branch. Valid installed models
   // return above, so a failed download never replaces an existing installation.
   await p.remove(destination); await p.move(stage, destination);
   this.#installed.set(id, destination); this.#emit(id, { state:'installed', error:null });
  }
  catch (error) {
   this.#emit(id, { state:error.name === 'AbortError' ? 'missing' : 'error', error:error.name === 'AbortError' ? null : error.message });
   throw error;
  }
  finally { await p.remove(stage); this.#jobs.delete(id); this.#emit(id, {}); }
 }
 /** Cancellation interrupts network IO; verified extraction finishes before cleanup. */
 cancel(id) { this.#jobs.get(id)?.abort(); }
 /** A lease protects files for a whole reader lifetime, including paused playback. */
 acquire(id) {
  this.#model(id); const path = this.#installed.get(id);
  if (!path || this.#status.get(id).state !== 'installed') throw Error('Speech model is not installed; download it in Settings → General → Read Aloud');
  this.#leases.set(id, (this.#leases.get(id) || 0)+1); this.#emit(id, {});
  let released = false;
  return { path, release:() => {
   if (released) return; released = true;
   this.#leases.set(id, this.#leases.get(id)-1); this.#emit(id, {});
  } };
 }
 /** Never unload a model underneath a reader; the caller can retry after closure. */
 async remove(id) {
  this.#model(id);
  if (this.#jobs.has(id)) throw Error('Model operation already in progress');
  if (this.#leases.get(id)) throw Error('Close readers using this model before removing it');
  this.#jobs.set(id, new AbortController());
  try {
   this.#emit(id, { state:'removing' });
   await this.#platform.remove(this.#path(this.#model(id))); this.#installed.delete(id);
   this.#emit(id, { state:'missing', received:0, error:null });
  }
  catch (error) {
   this.#installed.delete(id); this.#emit(id, { state:'error', error:error.message }); throw error;
  }
  finally { this.#jobs.delete(id); }
 }
}

/** Reject unsafe catalogs before IO; inference packages contain data, never code. */
function validateModel(model) {
 const safePath = p => typeof p === 'string' && /^[a-zA-Z0-9_./-]+$/.test(p)
  && !p.startsWith('/') && !p.split('/').some(s => !s || s === '.' || s === '..');
 const dataFile = p => safePath(p) && !/\.(?:exe|dll|dylib|so|js|mjs|wasm|sh)$/i.test(p);
 if (!/^[a-z][a-z0-9-]*$/.test(model.id) || !/^[a-zA-Z0-9._-]+$/.test(model.version)
  || !model.downloads?.length) throw Error('Invalid model manifest');
 const paths = new Set();
 for (const download of model.downloads) {
  if (!download.url?.startsWith('https://') || !/^[a-f0-9]{64}$/.test(download.sha256)
   || !Number.isSafeInteger(download.size) || download.size <= 0) throw Error('Invalid model manifest');
  for (const entry of download.entries || [download]) {
   if (!dataFile(entry.path) || paths.has(entry.path) || (entry.source && !safePath(entry.source))
    || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw Error('Invalid model manifest path');
   paths.add(entry.path);
  }
 }
}
