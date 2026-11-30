'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { getReaderSourceState } = require('../reader-source');

/** A real disposable Git checkout reproduces unchanged-HEAD build cache misses. */
test('reader build signatures include tracked edits and new source files but ignore build artifacts', async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'epilib-reader-source-'));
	const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' });
	try {
		git('init');
		await fs.writeFile(path.join(directory, '.gitignore'), 'build/\n.kokoro-assets/\n');
		await fs.writeFile(path.join(directory, 'reader.js'), 'original');
		git('add', '.');
		git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Fixture');
		const clean = await getReaderSourceState(directory);
		assert.equal(clean.local, false);
		await fs.writeFile(path.join(directory, 'reader.js'), 'changed');
		const edited = await getReaderSourceState(directory);
		assert.equal(edited.hash, clean.hash);
		assert.equal(edited.local, true);
		assert.notEqual(edited.sourceHash, clean.sourceHash);
		await fs.writeFile(path.join(directory, 'new provider.js'), 'new source');
		const added = await getReaderSourceState(directory);
		assert.notEqual(added.sourceHash, edited.sourceHash);
		await fs.mkdir(path.join(directory, 'build'));
		await fs.writeFile(path.join(directory, 'build/reader.js'), 'generated');
		assert.deepEqual(await getReaderSourceState(directory), added);
	}
	finally { await fs.rm(directory, { recursive: true, force: true }); }
});
