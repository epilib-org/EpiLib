/* global describe, before, after, it, assert, loadZoteroPane, importFileAttachment */
"use strict";

/**
 * Integrate spoken-position updates with a real Gecko PDF viewport. The speech
 * device is deliberately excluded: deterministic snapshots represent sentence
 * boundaries, while production navigation, scroll events and geometry execute
 * against the bundled reader. Everything uses the runner's disposable profile.
 */
describe('Read-aloud viewport following', function () {
	let win, reader, view, container, attachment;
	const lower = { pageIndex: 0, rects: [[40, 40, 140, 65]] };
	let upper;

	/** Open and zoom a fixture so following necessarily requires scrolling. */
	before(async function () {
		win = await loadZoteroPane();
		attachment = await importFileAttachment('test.pdf');
		reader = await Zotero.Reader.open(attachment.id, null, { window: win });
		await reader._initPromise;
		view = reader._internalReader._primaryView;
		await view.initializedPromise;
		const viewer = view._iframeWindow.PDFViewerApplication.pdfViewer;
		viewer.currentScale = 3;
		container = view._iframeWindow.document.getElementById('viewerContainer');
		const height = viewer.getPageView(0).pdfPage.view[3];
		upper = { pageIndex: 0, rects: [[40, height - 80, 140, height - 55]] };
		await Zotero.Promise.delay(300);
	});

	/** Stop pending speech navigation before closing the disposable reader. */
	after(async function () {
		if (view) await applyState({ active: false, popupOpen: false });
		reader?.close();
		win?.close();
		if (attachment) await attachment.eraseTx();
	});

	/** Build the same state shape supplied by ReadAloudManager at a boundary. */
	function state(position, overrides = {}) {
		return { active: true, paused: false, popupOpen: true, segments: [],
			activeSegment: { position: {}, sourcePosition: position },
			segmentGranularity: 'sentence', highlightGranularity: 'sentence', ...overrides };
	}

	/** Match the desktop bridge's compartment boundary. Passing privileged
	 * objects directly into the resource iframe can hide their properties. */
	function applyState(snapshot) {
		return view.setReadAloudState(Components.utils.cloneInto(snapshot, reader._iframeWindow));
	}

	/** Check actual content coordinates, allowing only subpixel rounding. */
	function assertVisible(position) {
		const rect = view.getPositionBoundingViewRect(Components.utils.cloneInto(position, reader._iframeWindow));
		assert.isAtLeast(rect[1], container.scrollTop - 2);
		assert.isAtMost(rect[3], container.scrollTop + container.clientHeight + 2);
	}

	/** Wait for actual animation completion rather than a machine-specific delay.
	 * Gecko smooth scrolling can last longer on a busy CI host or large screen. */
	async function settle() {
		await Zotero.Promise.delay(50);
		for (let i = 0; i < 50 && view._readAloudScrolling; i++) {
			await Zotero.Promise.delay(100);
		}
		assert.isFalse(view._readAloudScrolling, 'Automatic scroll must finish');
	}

	it('keeps successive spoken sentences inside the real PDF viewport', async function () {
		await applyState(state(lower));
		await settle();
		assertVisible(lower);
		await applyState(state(upper));
		await settle();
		assertVisible(upper);
	});

	it('suspends after manual scrolling and restores offscreen following on resume', async function () {
		const speaking = state(lower);
		await applyState(speaking);
		await settle();
		assertVisible(lower);
		assert.isAbove(container.scrollTop, 0, 'Fixture must require scrolling to reach the lower sentence');
		// Use the scalar setter: privileged option dictionaries passed straight
		// to the PDF iframe are opaque to its WebIDL methods unless cloned.
		container.scrollTop = 0;
		await Zotero.Promise.delay(200);
		assert.isFalse(view._readAloudPositionLocked, `Manual scroll at ${container.scrollTop}, automatic=${view._readAloudScrolling}`);
		await applyState({ ...speaking, activeSegment: { ...speaking.activeSegment } });
		await Zotero.Promise.delay(200);
		assert.equal(container.scrollTop, 0, 'New sentence must respect manual browsing');
		await applyState({ ...speaking, paused: true });
		await applyState(speaking);
		await settle();
		assertVisible(lower);
	});

	it('cancels a queued jump when paused before the navigation runs', async function () {
		const initial = container.scrollTop;
		const speaking = state(upper);
		await applyState(speaking);
		await applyState({ ...speaking, paused: true });
		await Zotero.Promise.delay(300);
		assert.closeTo(container.scrollTop, initial, 1, 'Pausing must not jump to another sentence');
	});

	it('a wheel gesture suspends follow even while an automatic scroll is in flight', async function () {
		await applyState(state(lower));
		view._readAloudScrolling = true;
		const wheelOptions = Components.utils.cloneInto({ deltaY: -100, bubbles: true }, view._iframeWindow);
		const wheel = new view._iframeWindow.WheelEvent('wheel', wheelOptions);
		assert.equal(wheel.deltaY, -100, 'Fixture must deliver a real wheel delta across compartments');
		container.dispatchEvent(wheel);
		assert.isFalse(view._readAloudPositionLocked);
	});
});
