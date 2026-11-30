/* global describe, before, after, it, assert, loadZoteroPane, importFileAttachment */
"use strict";

/**
 * Exercise the packaged selector, native runtime, real model assets and decoded
 * audio together. Networking stays disabled for the entire suite. Documents and
 * preferences belong to the runner's disposable profile, never a user library.
 */
describe('Additional offline speech engines', function () {
	this.timeout(180000);
	let win, reader, item, internal, manager, doc, controller, wasOffline;
	const requests = [];
	const observer = { observe(channel) { requests.push(channel.QueryInterface(Ci.nsIHttpChannel).URI.spec); } };
	const tick = () => Zotero.Promise.delay(100);
	const clone = value => Cu.cloneInto(value, reader._iframeWindow);

	/** Open a real PDF and enumerate voices before any model has been requested. */
	before(async function () {
		if (!Zotero.isMac) this.skip(); // Native assets are currently bundled on macOS.
		win = await loadZoteroPane(); item = await importFileAttachment('test.pdf');
		reader = await Zotero.Reader.open(item.id, null, { window: win });
		await reader._initPromise;
		internal = Cu.waiveXrays(reader._internalReader);
		await internal._primaryView.initializedPromise;
		manager = Cu.waiveXrays(internal._readAloudManager); doc = reader._iframeWindow.document;
		wasOffline = Services.io.offline; Services.io.offline = true;
		Services.obs.addObserver(observer, 'http-on-modify-request');
		await manager.loadVoices(false);
		manager.setLanguage('en', clone({ region: 'US' })); manager.selectTier('local');
	});

	/** Restore process state even after a failed speech assertion; release live wrappers first. */
	after(async function () {
		if (!Zotero.isMac) return;
		try { controller?.destroy(); manager?.deactivate(); }
		finally {
			Services.obs.removeObserver(observer, 'http-on-modify-request'); Services.io.offline = wasOffline;
			reader?.close(); win?.close(); if (item) await item.eraseTx();
		}
	});

	/** Poll actual playback/model state with useful failures and a bounded timeout. */
	async function until(predicate) {
		const deadline = Date.now() + 150000;
		while (!predicate()) {
			if (controller?.error) throw new Error(controller.lastError?.message || controller.error);
			if (Date.now() > deadline) throw new Error('Offline speech did not become ready');
			await Zotero.Promise.delay(50);
		}
	}

	it('lists eight Kitten and three Pocket voices without loading their models', function () {
		const voices = Array.from(manager.allVoices);
		assert.equal(voices.filter(v => v.id.startsWith('kitten-')).length, 8);
		assert.equal(voices.filter(v => v.id.startsWith('pocket-')).length, 3);
		assert.isFalse(reader._offlineSpeechHost.hasModel);
	});

	it('offers both engines in the real Options picker and persists selection without autoplay', async function () {
		manager._active = true; manager._paused = true;
		internal._updateState(clone({ readAloudFirstRunPopup: false }));
		internal._updateReadAloudUIState(clone({ popupOpen: true, lang: 'en' })); await tick();
		doc.querySelector('.read-aloud-popup .row.buttons button').click(); await tick();
		for (const [label, id] of [['KittenTTS 0.8', 'kitten-jasper'], ['Pocket TTS', 'pocket-alba']]) {
			doc.querySelector('[role="combobox"][aria-label="Voice engine"]').click(); await tick();
			const option = Array.from(doc.querySelectorAll('[role="option"]')).find(node => node.textContent.includes(label));
			assert.isOk(option); assert.notEqual(option.getAttribute('aria-disabled'), 'true');
			option.dispatchEvent(new reader._iframeWindow.PointerEvent('pointerup', clone({ bubbles: true }))); await tick();
			assert.equal(manager.selectedVoiceID, id);
			assert.equal(JSON.parse(Zotero.Prefs.get('reader.readAloudVoices')).en.voice, id);
			assert.isTrue(manager.paused);
			assert.isFalse(reader._offlineSpeechHost.hasModel, 'Choosing an engine must not load or play it');
		}
		internal.toggleReadAloudPopup(false);
	});

	for (const [engine, voiceID, alternate] of [['kitten', 'kitten-jasper', 'kitten-bella'], ['pocket', 'pocket-alba', 'pocket-bill']]) {
		it(`${engine} synthesizes offline, decodes audio, pauses and retains its model on voice changes`, async function () {
			const voice = Cu.waiveXrays(Array.from(manager.allVoices).find(v => v.id === voiceID));
			controller = Cu.waiveXrays(voice.getController(clone([{ text: 'EpiLib reads this paragraph privately on your computer.' }]), null, null));
			controller._audio.muted = true; controller.paused = false;
			await until(() => controller._audio.currentTime > 0.1);
			assert.isAbove(controller._audio.duration, 0.1);
			assert.equal(controller.error, null);
			const client = controller._deps.client;
			assert.include(['coreml-automatic', 'native-cpu'], client.backend);
			dump(`  ${engine} backend: ${client.backend}\n`);
			controller.paused = true;
			const position = controller._audio.currentTime; await tick();
			assert.closeTo(controller._audio.currentTime, position, 0.03);
			const worker = reader._offlineSpeechHost.workers.get(engine);
			controller.destroy();
			const nextVoice = Cu.waiveXrays(Array.from(manager.allVoices).find(v => v.id === alternate));
			controller = Cu.waiveXrays(nextVoice.getController(clone([{ text: 'Another local voice uses the same loaded model.' }]), null, null));
			controller._audio.muted = true;
			assert.equal(controller._deps.client, client);
			assert.equal(reader._offlineSpeechHost.workers.get(engine), worker);
			controller.paused = false; await until(() => controller._audio.currentTime > 0.1);
			assert.deepEqual(requests, [], 'No model or audio request may leave this machine');
			controller.destroy(); controller = null;
		});
	}

	it('reader closure releases all additional model owners', async function () {
		const host = reader._offlineSpeechHost;
		assert.isTrue(host.hasModel);
		reader.close(); manager = controller = null;
		await until(() => host.closed);
		assert.isFalse(host.hasModel); assert.equal(host.pending.size, 0);
		reader = null;
	});
});
