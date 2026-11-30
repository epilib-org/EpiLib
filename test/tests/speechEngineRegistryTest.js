/* global describe, before, after, it, assert, loadZoteroPane, importFileAttachment */
'use strict';

/**
 * Integration contract for the OO boundary: switch three different real engines
 * in one reader, then return to the first. Networking is disabled and documents
 * belong only to the runner's disposable profile. Existing suites separately
 * cover UI labels, scroll following, reopening and detailed model behavior.
 */
describe('Registered offline engine switching', function () {
 this.timeout(180000);
 let win, reader, item, manager, oldOffline;
 const requests = [];
 const observer = { observe(channel) { requests.push(channel.QueryInterface(Ci.nsIHttpChannel).URI.spec); } };
 before(async function () {
  if (!Zotero.isMac) this.skip();
  win = await loadZoteroPane(); item = await importFileAttachment('test.pdf');
  reader = await Zotero.Reader.open(item.id, null, { window: win }); await reader._initPromise;
  const internal = Cu.waiveXrays(reader._internalReader);
  await internal._primaryView.initializedPromise;
  manager = Cu.waiveXrays(internal._readAloudManager);
  oldOffline = Services.io.offline; Services.io.offline = true;
  Services.obs.addObserver(observer, 'http-on-modify-request');
  await manager.loadVoices(false);
  manager.setLanguage('en', Cu.cloneInto({ region: 'US' }, reader._iframeWindow));
  manager.selectTier('local'); manager._active = true; manager._paused = true;
 });
 after(async function () {
  if (!Zotero.isMac) return;
  try { manager?.deactivate(); }
  finally {
   Services.obs.removeObserver(observer, 'http-on-modify-request'); Services.io.offline = oldOffline;
   reader?.close(); win?.close(); if (item) await item.eraseTx();
  }
 });
 it('switches engines without overlapping playback, losing saved IDs or reloading the first session', async function () {
  const sessions = new Map(); let previous;
  for (const id of ['kitten-jasper', 'pocket-alba', 'kokoro-af_heart', 'kitten-bella']) {
   manager.setSegments(Cu.cloneInto([{ text: 'EpiLib keeps this sentence private while switching local voices.' }], reader._iframeWindow), null, null);
   manager.selectVoice(id);
   const controller = Cu.waiveXrays(manager._controller);
   controller._audio.muted = true;
   if (previous) assert.isTrue(previous._audio.paused, 'The prior engine must stop playing');
   assert.equal(JSON.parse(Zotero.Prefs.get('reader.readAloudVoices')).en.voice, id);
   const engine = id.split('-')[0];
   if (sessions.has(engine)) assert.equal(controller._deps.client, sessions.get(engine), 'Return to an engine must reuse its model session');
   sessions.set(engine, controller._deps.client);
   manager.play();
   const deadline = Date.now() + 120000;
   while (controller._audio.currentTime < 0.1) {
    if (controller.error) throw new Error(controller.lastError?.message || controller.error);
    if (Date.now() > deadline) throw new Error('Registered engine did not start playback: ' + engine);
    await Zotero.Promise.delay(50);
   }
   manager.pause(); previous = controller;
  }
  assert.equal(sessions.size, 3);
  assert.deepEqual(requests, [], 'Switching models must remain offline');
  assert.isTrue(reader.hasLoadedReadAloudModel);
  const kokoro = reader._kokoroNativeHost, additional = reader._offlineSpeechHost;
  reader.close(); reader = manager = previous = null;
  for (let i = 0; i < 50 && (!kokoro.closed || !additional.closed); i++) await Zotero.Promise.delay(20);
  assert.isTrue(kokoro.closed); assert.isTrue(additional.closed);
  assert.equal(kokoro.pending.size + additional.pending.size, 0);
 });
});
