'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

/**
 * Git HEAD identifies upstream prebuilt archives, but does not identify a local
 * developer's source. Include tracked differences and untracked source bytes so
 * new providers and edits cannot silently reuse an old reader. Git's ignore
 * rules omit dependencies, generated output and downloaded model assets.
 */
async function getReaderSourceState(directory) {
	const git = async args => (await promisify(execFile)('git', args,
		{ cwd: directory, maxBuffer: 32 * 1024 * 1024 })).stdout;
	const [head, diff, untracked] = await Promise.all([
		git(['rev-parse', 'HEAD']), git(['diff', 'HEAD', '--binary']),
		git(['ls-files', '--others', '--exclude-standard', '-z'])
	]);
	const hash = head.trim();
	const local = !!(diff || untracked);
	if (!local) return { hash, sourceHash: hash, local };
	const digest = createHash('sha256').update(hash).update('\0').update(diff);
	for (const file of untracked.split('\0').filter(Boolean).sort()) {
		digest.update('\0').update(file).update('\0').update(await fs.readFile(path.join(directory, file)));
	}
	return { hash, sourceHash: digest.digest('hex'), local };
}

module.exports = { getReaderSourceState };
