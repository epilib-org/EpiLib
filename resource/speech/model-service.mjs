import { ModelStore } from './model-store.mjs';
// Services, IOUtils and PathUtils are privileged Gecko globals in this runtime.
const { setTimeout, clearTimeout } = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
const { Downloads } = ChromeUtils.importESModule('resource://gre/modules/Downloads.sys.mjs');
const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');

/** Gecko IO adapter. Executable runtimes are never downloaded by this module. */
export class GeckoModelPlatform {
 /** PathUtils requires one component per argument; catalog paths use POSIX slashes. */
 join(first, ...parts) { return PathUtils.join(first, ...parts.flatMap(part => part.split('/'))); }
 mkdir(path) { return IOUtils.makeDirectory(path, { createAncestors:true }); }
 exists(path) { return IOUtils.exists(path); }
 remove(path) { return IOUtils.remove(path, { recursive:true, ignoreAbsent:true }); }
 move(from, to) { return IOUtils.move(from, to, { noOverwrite:true }); }
 /** lstat semantics reject symlinks; catalog paths never contain parent escapes. */
 async regular(path) {
  try { return (await IOUtils.stat(path, { followSymlinks:false })).type === 'regular'; }
  catch { return false; }
 }
 /** Stream SHA-256 through Gecko so large model graphs do not require a JS copy. */
 async hash(path) {
  const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(path);
  const stream = Cc['@mozilla.org/network/file-input-stream;1'].createInstance(Ci.nsIFileInputStream);
  stream.init(file, -1, 0, 0);
  try {
   const hash = Cc['@mozilla.org/security/hash;1'].createInstance(Ci.nsICryptoHash);
   hash.init(hash.SHA256); hash.updateFromStream(stream, 0xffffffff);
   return Array.from(hash.finish(false), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  }
  finally { stream.close(); }
 }
 /**
  * Stream to disk using Gecko's downloader. Progress is bounded by the pinned
  * size; cancel and timeout tear down the transfer and remove its partial file.
  * URLs are public model sources and never receive account/provider credentials.
  */
 async download(url, path, { signal, size, onProgress = () => {} }) {
  if (signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
  const download = await Downloads.createDownload({ source:{ url, isPrivate:true }, target:path });
  let tooLarge = false, timedOut = false;
  const cancel = () => download.cancel();
  download.onchange = () => {
   if (download.currentBytes > size) { tooLarge = true; cancel(); }
   onProgress(download.currentBytes);
  };
  signal.addEventListener('abort', cancel, { once:true });
  const timer = setTimeout(() => { timedOut = true; cancel(); }, 15 * 60 * 1000);
  try {
   if (signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
   await download.start();
   if (tooLarge || download.currentBytes !== size) throw Error('Model download size mismatch');
  }
  catch (error) {
   if (signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
   if (timedOut) throw Error('Model download timed out; please retry');
   if (tooLarge) throw Error('Model download exceeds the expected size');
   throw error;
  }
  finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); await download.finalize(true); }
 }
 /**
  * macOS Kitten/Pocket archives are SHA-verified before this method is called.
  * Extract only catalog-listed members, then move ordinary files into staging.
  * The trusted system tar handles bzip2; no downloaded executable is launched.
  */
 async extract(archive, destination, entries) {
  const unpack = PathUtils.join(destination, 'unpack'); await this.mkdir(unpack);
  try {
   const process = await Subprocess.call({ command:'/usr/bin/tar', arguments:['-xjf', archive, '-C', unpack,
    '--no-same-owner', ...entries.map(entry => entry.source)], stderr:'stdout' });
   const output = process.stdout.readString(); const result = await process.wait(); await output;
   if (result.exitCode) throw Error('Unable to unpack the downloaded speech model');
   for (const entry of entries) {
    const from = this.join(unpack, entry.source), to = this.join(destination, entry.path);
    if (!await this.regular(from)) throw Error('Unexpected file type in speech model');
    await this.mkdir(PathUtils.parent(to)); await this.move(from, to);
   }
  }
  finally { await this.remove(unpack); }
 }
}

/**
 * One application-owned store; UI windows only subscribe and never own downloads.
 * The EpiLib application-data directory survives app replacements and is isolated
 * from official Zotero. Tests explicitly supply a disposable root and adapter.
 */
export class SpeechModelService {
 constructor({ root, catalog, platform = new GeckoModelPlatform() }) {
  this.store = new ModelStore({ root, catalog, platform });
  this.ready = this.store.initialize(); this.root = root; this.platform = platform;
 }
 /** Logical local URLs are identifiers, not public filesystem substitutions. */
 snapshot() {
  return Object.fromEntries(this.store.catalog.filter(model => this.store.status(model.id).state === 'installed')
   .map(model => [model.id, `resource://epilib-speech-${model.id}/`]));
 }
 /**
  * Read only manifest-listed data. Native paths, credentials and arbitrary
  * profile files are never exposed to reader content. The reader holds a lease
  * for the duration of each call and its whole playback/session lifetime.
  */
 async readAsset(id, path) {
  const model = this.store.catalog.find(model => model.id === id);
  const entry = model?.downloads.flatMap(download => download.entries || [download]).find(file => file.path === path);
  if (!entry) throw Error('Unknown installed speech asset');
  const lease = this.store.acquire(id);
  try { return { bytes:await IOUtils.read(this.platform.join(lease.path, path)), status:200 }; }
  finally { lease.release(); }
 }
}
let singleton;
/** Initialize once, filtering native-only models on unsupported operating systems. */
export function getSpeechModelService({ testRoot, ioPlatform } = {}) {
 if (!singleton) singleton = (async () => {
  const catalog = await (await fetch('resource://zotero/speech/models.json')).json();
  const platform = Services.appinfo.OS === 'Darwin' ? 'mac' : Services.appinfo.OS === 'WINNT' ? 'win' : 'linux';
  const root = testRoot || PathUtils.join(PathUtils.profileDir, 'speech-models');
  const service = new SpeechModelService({ root, platform:ioPlatform, catalog:catalog.filter(model => model.platforms.includes(platform)) });
  await service.ready; return service;
 })();
 return singleton;
}
