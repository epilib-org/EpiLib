/* global describe, before, after, beforeEach, it, assert, loadZoteroPane, importFileAttachment */
"use strict";

/**
 * Exercise the packaged React popup, desktop preference bridge, and real PDF
 * viewport together. Only speech timing is synthetic: no OS voice is played and
 * no neural model has to load to test a settings change. Actual Kokoro synthesis
 * and device pause/resume remain covered by kokoroReadAloudTest.js.
 * All documents and preferences belong to the runner's disposable profile.
 */
describe('Read-aloud option discovery and persistence', function () {
	let win, reader, attachment, internal, manager, doc, systemVoice;
	const pref = 'reader.readAloud.pauseOnScroll';

	/** Open an ordinary PDF using the same desktop bridge as the product. */
	before(async function () {
		win = await loadZoteroPane();
		attachment = await importFileAttachment('test.pdf');
		await openReader();
	});

	/** Release test-owned readers and preferences, including on assertion failure. */
	after(async function () {
		internal?._updateReadAloudUIState(clone({ popupOpen: false }));
		manager?.deactivate();
		reader?.close();
		win?.close();
		Zotero.Prefs.clear(pref);
		Zotero.Prefs.clear('reader.readAloudVoices');
		if (attachment) await attachment.eraseTx();
	});

	/** Ensure each case starts paused and no previous dropdown obscures controls. */
	beforeEach(async function () {
		// Close first: the product intentionally activates a newly resolved voice
		// while its popup is open. Teardown must not accidentally start playback.
		// Use the production close boundary: merely hiding UI and deactivating
		// the manager leaves a pending extraction able to reach the next case.
		internal.toggleReadAloudPopup(false);
		Zotero.Prefs.clear(pref);
		await tick();
	});

	/** Cross Gecko compartments exactly as the production desktop host does. */
	function clone(value) { return Cu.cloneInto(value, reader._iframeWindow); }
	/** Let React commit and real preference observers receive their notifications. */
	function tick() { return Zotero.Promise.delay(100); }

	/** Bind fresh iframe references after a close/reopen, without retaining dead objects. */
	async function openReader() {
		reader = await Zotero.Reader.open(attachment.id, null, { window: win });
		await reader._initPromise;
		internal = Cu.waiveXrays(reader._internalReader);
		await internal._primaryView.initializedPromise;
		manager = Cu.waiveXrays(internal._readAloudManager);
		await manager.loadVoices(false);
		manager.setLanguage('en', clone({ region: 'US' }));
		manager.selectTier('local');
		doc = reader._iframeWindow.document;
		systemVoice = Array.from(manager.allVoices, v => Cu.waiveXrays(v))
			.find(v => v.id.startsWith('local-') && v.language === 'en-US');
	}

	/** Expand options through the actual button; do not render a substitute UI. */
	async function openOptions() {
		// Match an already opened, paused read-aloud session. The root reader
		// otherwise auto-activates speech when a voice resolves for the first time.
		manager._active = true;
		manager._paused = true;
		internal._updateState(clone({ readAloudFirstRunPopup: false }));
		internal._updateReadAloudUIState(clone({ popupOpen: true, lang: 'en' }));
		await tick();
		doc.querySelector('.read-aloud-popup .row.buttons button').click();
		await tick();
	}

	/** Open an accessible select and activate its option as a pointer would. */
	async function choose(label, text) {
		const control = doc.querySelector(`[role="combobox"][aria-label="${label}"]`);
		assert.isOk(control, `${label} must be discoverable in Options`);
		control.click();
		await tick();
		const option = Array.from(doc.querySelectorAll('[role="option"]'))
			.find(node => node.textContent.includes(text));
		assert.isOk(option, `${text} must be available`);
		assert.notEqual(option.getAttribute('aria-disabled'), 'true');
		option.dispatchEvent(new reader._iframeWindow.PointerEvent('pointerup', clone({ bubbles: true })));
		await tick();
	}

	it('shows a labeled engine selector without silently changing the saved system voice', async function () {
		if (!systemVoice) this.skip(); // Headless Linux may have no speech voices installed.
		manager.selectVoice(systemVoice.id);
		await openOptions();
		const engine = doc.querySelector('[role="combobox"][aria-label="Voice engine"]');
		assert.isOk(engine, 'Kokoro must have a discoverable engine selector');
		assert.isAbove(engine.getBoundingClientRect().height, 0);
		assert.include(doc.querySelector('.read-aloud-popup').textContent, 'Voice engine');
		assert.include(engine.textContent, 'System voices');
		assert.equal(manager.selectedVoiceID, systemVoice.id);
	});

	it('selects Kokoro explicitly and shows only its compatible voices, without starting a preview', async function () {
		if (systemVoice) manager.selectVoice(systemVoice.id);
		await openOptions();
		await choose('Voice engine', 'Kokoro (offline)');
		assert.equal(manager.selectedVoiceID, 'kokoro-af_heart');
		assert.isTrue(manager.paused);
		assert.isFalse(Array.from(doc.querySelectorAll('audio')).some(audio => !audio.paused),
			'Engine selection alone must not start an audio preview');
		assert.equal(JSON.parse(Zotero.Prefs.get('reader.readAloudVoices')).en.voice, 'kokoro-af_heart');
		doc.querySelector('[role="combobox"][aria-label="Voice"]').click();
		await tick();
		const labels = Array.from(doc.querySelectorAll('[role="option"]'), node => node.textContent);
		assert.lengthOf(labels, 2);
		assert.isTrue(labels.some(label => label.includes('Heart')));
		assert.isTrue(labels.some(label => label.includes('Michael')));
		assert.isFalse(labels.some(label => label.includes('More Voices')),
			'OS preferences do not install Kokoro voices');
	});

	it('uses the saved UK Kokoro voice to restore the engine and region', async function () {
		manager.applyPersistedVoices(clone({ voice: 'kokoro-bf_emma', region: 'GB', tierVoices: { local: 'kokoro-bf_emma' } }));
		await openOptions();
		assert.include(doc.querySelector('[aria-label="Voice engine"]').textContent, 'Kokoro');
		doc.querySelector('[role="combobox"][aria-label="Voice"]').click();
		await tick();
		const labels = Array.from(doc.querySelectorAll('[role="option"]'), node => node.textContent);
		assert.lengthOf(labels, 2);
		assert.isTrue(labels.some(label => label.includes('Emma')));
		assert.isTrue(labels.some(label => label.includes('George')));
	});

	it('shows a labeled, default-on pause-on-scroll toggle', async function () {
		await openOptions();
		const toggle = doc.querySelector('#read-aloud-pause-on-scroll');
		assert.isOk(toggle, 'Options must expose scroll-pause behavior');
		assert.isTrue(toggle.checked);
		assert.equal(Zotero.Prefs.get(pref), true);
		assert.include(toggle.closest('label').textContent, 'Pause speech when I scroll away');
		assert.isAbove(toggle.getBoundingClientRect().height, 0);
	});

	it('persists checkbox changes and updates another open reader without resuming speech', async function () {
		const otherItem = await importFileAttachment('test.pdf');
		let other;
		try {
			other = await Zotero.Reader.open(otherItem.id, null, { window: win });
			await other._initPromise;
			await openOptions();
			doc.querySelector('#read-aloud-pause-on-scroll').click();
			await tick();
			assert.equal(Zotero.Prefs.get(pref), false);
			assert.isFalse(internal._state.readAloudState.pauseOnScroll);
			assert.isFalse(Cu.waiveXrays(other._internalReader)._state.readAloudState.pauseOnScroll);
			assert.isTrue(manager.paused, 'Changing a preference must not resume audio');
			Zotero.Prefs.set(pref, true);
			await tick();
			assert.isTrue(doc.querySelector('#read-aloud-pause-on-scroll').checked);
		}
		finally {
			other?.close();
			await otherItem.eraseTx();
		}
	});

	it('restores the disabled preference when a new reader iframe is created', async function () {
		Zotero.Prefs.set(pref, false);
		reader.close();
		await tick();
		await openReader();
		await openOptions();
		assert.isFalse(doc.querySelector('#read-aloud-pause-on-scroll').checked);
		assert.isFalse(internal._state.readAloudState.pauseOnScroll);
	});

	it('accepts a preference-driven closed snapshot before the PDF jump button exists', async function () {
		const view = internal._primaryView;
		const button = view._readAloudJumpButton;
		try {
			// Model the short interval between iframe construction and PDF _init.
			// Keep the real rendering/reader methods and await their rejection so
			// an unhandled exception cannot be hidden behind a passing UI assertion.
			view._readAloudJumpButton = undefined;
			await view.setReadAloudState(clone({ active: false, paused: true,
				popupOpen: false, segments: [], activeSegment: null }));
			assert.isNull(view._readAloudJumpButtonParagraph);
			assert.isNull(view._readAloudJumpButtonMatch);
		}
		finally {
			view._readAloudJumpButton = button;
		}
	});

	/**
	 * Keep the real geometry, native scroll event, reader callback and manager;
	 * only supply a deterministic spoken sentence instead of an audio clock.
	 */
	for (const enabled of [false, true]) {
		it(`manual scroll suspends following and ${enabled ? 'pauses' : 'continues'} speech when the toggle is ${enabled}`, async function () {
			Zotero.Prefs.set(pref, enabled);
			// Preference observers push a new view snapshot asynchronously. Let
			// that finish before installing the deterministic speech snapshot.
			await tick();
			const view = internal._primaryView;
			const container = view._iframeWindow.document.getElementById('viewerContainer');
			view._iframeWindow.PDFViewerApplication.pdfViewer.currentScale = 3;
			manager._active = true;
			manager._paused = false;
			await view.setReadAloudState(clone({ active: true, paused: false, popupOpen: true,
				segments: [], activeSegment: { position: {}, sourcePosition: { pageIndex: 0, rects: [[40, 40, 140, 65]] } },
				segmentGranularity: 'sentence', highlightGranularity: 'sentence' }));
			for (let i = 0; i < 100 && !(container.scrollTop > 0 && !view._readAloudScrolling); i++) await tick();
			assert.isAbove(container.scrollTop, 0, 'The spoken sentence must first be in view');
			container.scrollTop = 0;
			await tick();
			assert.isFalse(view._readAloudPositionLocked, 'Manual browsing always suspends automatic following');
			assert.equal(manager.paused, enabled);
		});
	}
});
