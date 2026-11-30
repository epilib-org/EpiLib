/* global describe, it, before, after, assert, loadPrefPane */
/** Native integration of real downloader, disk verification, installer and Settings. */
describe('Optional speech model installation', function () {
 this.timeout(30000);
 let directory, server, platform, service, catalog, preferences;
 const bytes = 'small verified model fixture';
 before(async function () {
  const { GeckoModelPlatform, SpeechModelService } = ChromeUtils.importESModule('resource://zotero/speech/model-service.mjs');
  platform = new GeckoModelPlatform();
  directory = PathUtils.join(Zotero.Profile.dir, 'optional-model-integration'); await platform.mkdir(directory);
  const source = PathUtils.join(directory,'source.onnx'); await IOUtils.writeUTF8(source,bytes);
  const digest = await platform.hash(source);
  catalog = [{ id:'fixture', version:'1', label:'Fixture model', downloads:[{path:'model.onnx',url:'https://example.invalid/model',sha256:digest,size:bytes.length}] }];
  const { HttpServer } = ChromeUtils.importESModule('chrome://remote/content/server/httpd.sys.mjs');
  server = new HttpServer(); server.registerPathHandler('/model', (_request,response) => {
   response.setHeader('Content-Type','application/octet-stream',false); response.write(bytes);
  }); server.start(-1);
  // Only URL routing is replaced; Downloads, progress, verification, rename,
  // leases, installation and removal all use their production implementations.
  const download = platform.download.bind(platform);
  platform.download = (_url,file,options) => download(`http://localhost:${server.identity.primaryPort}/model`,file,options);
  service = new SpeechModelService({root:PathUtils.join(directory,'models'),catalog,platform}); await service.ready;
 });
 after(async function () {
  preferences?.close(); if (server) await new Promise(resolve=>server.stop(resolve));
  if (directory) await platform.remove(directory);
 });
 it('reads installed assets through the host while rejecting arbitrary profile paths', async function () {
  const { getSpeechModelService }=ChromeUtils.importESModule('resource://zotero/speech/model-service.mjs');
  const installed=await getSpeechModelService(); assert.isOk(installed.snapshot().kokoro);
  const result=await installed.readAsset('kokoro','model/tokenizer.json');
  assert.equal(result.status,200); assert.isOk(JSON.parse(new TextDecoder().decode(result.bytes)).model);
  for(const path of ['../prefs.js','/etc/passwd','model/../../prefs.js']) {
   let error; try { await installed.readAsset('kokoro',path); } catch(e) { error=e; }
   assert.include(error.message,'Unknown installed speech asset');
  }
 });
 it('resolves nested catalog paths using native PathUtils components', function () {
  assert.equal(platform.join(directory, 'model/onnx/model.onnx'), PathUtils.join(directory,'model','onnx','model.onnx'));
 });
 it('downloads over HTTP, verifies SHA-256, atomically installs and removes', async function () {
  const states=[]; const unsubscribe=service.store.subscribe(()=>states.push(service.store.status('fixture').state));
  await service.store.install('fixture'); unsubscribe();
  assert.include(states,'downloading'); assert.include(states,'verifying');
  assert.equal(service.store.status('fixture').state,'installed');
  const lease=service.store.acquire('fixture');
  assert.equal(await IOUtils.readUTF8(PathUtils.join(lease.path,'model.onnx')),bytes);
  let error; try { await service.store.remove('fixture'); } catch(e) { error=e; }
  assert.include(error.message,'Close readers'); lease.release(); await service.store.remove('fixture');
  assert.equal(service.store.status('fixture').state,'missing');
 });
 it('renders labeled controls and completes Download/Remove through the actual preferences DOM', async function () {
  preferences = await loadPrefPane('general');
  const pane=preferences.Zotero_Preferences.General;
  for(let i=0;i<100 && !pane._speechModelsView;i++) await Zotero.Promise.delay(50);
  assert.isOk(pane._speechModelsView, preferences.document.getElementById('speech-model-message').textContent);
  assert.equal(preferences.document.querySelectorAll('#speech-model-downloads tr').length,3);
  pane._speechModelsView.destroy(); preferences.document.getElementById('speech-model-downloads').replaceChildren();
  const { SpeechModelsView }=ChromeUtils.importESModule('chrome://zotero/content/preferences/speechModels.mjs');
  const view=new SpeechModelsView(preferences.document, service);
  try {
   const button=preferences.document.querySelector('#speech-model-downloads button');
   assert.equal(button.textContent,'Download'); button.click();
   for(let i=0;i<200 && service.store.status('fixture').state!=='installed';i++) await Zotero.Promise.delay(25);
   assert.equal(service.store.status('fixture').state,'installed'); assert.equal(button.textContent,'Remove');
   button.click();
   for(let i=0;i<100 && service.store.status('fixture').state!=='missing';i++) await Zotero.Promise.delay(25);
   assert.equal(service.store.status('fixture').state,'missing'); assert.equal(button.textContent,'Download');
  } finally { view.destroy(); }
 });
 it('enables a newly installed engine in an already open reader without loading it', async function () {
  this.timeout(60000);
  const { getSpeechModelService }=ChromeUtils.importESModule('resource://zotero/speech/model-service.mjs');
  const installed=await getSpeechModelService(); await installed.store.remove('kitten');
  const win=await loadZoteroPane(), item=await importFileAttachment('test.pdf'); let reader;
  const original=installed.platform.download;
  try {
   reader=await Zotero.Reader.open(item.id,null,{window:win}); await reader._initPromise;
   const manager=Cu.waiveXrays(reader._internalReader._readAloudManager); await manager.loadVoices(false);
   assert.isFalse(Array.from(manager.allVoices).some(voice=>voice.id.startsWith('kitten-')));
   const archive=PathUtils.join(Services.dirsvc.get('XREExeF',Ci.nsIFile).parent.parent.path,
    'Resources','app','speech-test-downloads','kitten.tar.bz2');
   installed.platform.download=async (_url,file)=>IOUtils.copy(archive,file);
   await installed.store.install('kitten');
   for(let i=0;i<200 && !Array.from(manager.allVoices).some(voice=>voice.id.startsWith('kitten-'));i++) await Zotero.Promise.delay(25);
   assert.equal(Array.from(manager.allVoices).filter(voice=>voice.id.startsWith('kitten-')).length,8);
   assert.isFalse(reader._offlineSpeechHost.hasModel,'Installing/enumerating must not run inference');
   assert.isTrue(installed.store.status('kitten').inUse,'The open reader must protect installed files');
  } finally {
   installed.platform.download=original; reader?.close(); win.close(); await item.eraseTx();
  }
 });
 it('cancels a real in-flight download and cleans its staging directory', async function () {
  const { SpeechModelService, GeckoModelPlatform }=ChromeUtils.importESModule('resource://zotero/speech/model-service.mjs');
  const io=new GeckoModelPlatform(); const download=io.download.bind(io); let response;
  server.registerPathHandler('/slow', (_request,r)=>{response=r; r.processAsync(); r.write('s');});
  io.download=(_url,file,options)=>download(`http://localhost:${server.identity.primaryPort}/slow`,file,options);
  const root=PathUtils.join(directory,'cancelled');
  const next=new SpeechModelService({root,catalog,platform:io}); await next.ready;
  let error;
  const pending=next.store.install('fixture').catch(e=>{error=e;});
  try {
   for(let i=0;i<100 && !response;i++) await Zotero.Promise.delay(10);
   assert.isOk(response); next.store.cancel('fixture'); await pending;
   assert.equal(error.name,'AbortError'); assert.equal(next.store.status('fixture').state,'missing');
   assert.isFalse(await IOUtils.exists(PathUtils.join(root,'fixture-1.partial')));
  } finally { response?.finish(); }
 });
 it('rejects oversized downloads and exposes Retry rather than enabling the model', async function () {
  const { SpeechModelService }=ChromeUtils.importESModule('resource://zotero/speech/model-service.mjs');
  const smaller=JSON.parse(JSON.stringify(catalog)); smaller[0].downloads[0].size=1;
  const next=new SpeechModelService({root:PathUtils.join(directory,'oversize'),catalog:smaller,platform}); await next.ready;
  let error; try { await next.store.install('fixture'); } catch(e) { error=e; }
  assert.isOk(error); assert.equal(next.store.status('fixture').state,'error'); assert.isNull(next.store.location('fixture'));
 });
});
