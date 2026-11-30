import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// Execute the production tab-unloading decision. Replace only the surrounding
// tab registry/reader lookup; the predicate itself is not duplicated in tests.
const source = readFileSync(new URL('../../chrome/content/zotero/tabs.js', import.meta.url), 'utf8');
const decision = source.match(/this\.canUnload = (function \(id\) \{[\s\S]*?\n\t\});/)[1];
for (const loaded of [true, false]) {
	test(`a background paused reader ${loaded ? 'retains' : 'can unload without'} a loaded Kokoro model`, () => {
		const canUnload = vm.runInNewContext(`(${decision})`, {
			Zotero: { Reader: { getByTabID: () => ({ hasLoadedReadAloudModel: loaded }) } }
		});
		const registry = { _getTab: () => ({ tab: { id: 'reader', type: 'reader', audioStatus: { active: true, paused: true } } }),
			_selectedID: 'library', _loadableTypes: ['reader'], _isLibraryTab: () => false };
		assert.equal(canUnload.call(registry, 'reader'), !loaded);
	});
}
