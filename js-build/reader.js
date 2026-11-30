'use strict';

const fs = require('fs-extra');
const path = require('path');
const util = require('util');
const exec = util.promisify(require('child_process').exec);
const { getSignatures, writeSignatures, onSuccess, onError } = require('./utils');
const { buildsURL } = require('./config');
const { getReaderSourceState } = require('./reader-source');

async function getReader(signatures) {
	const t1 = Date.now();

	const modulePath = path.join(__dirname, '..', 'reader');
	
	const { hash, sourceHash, local } = await getReaderSourceState(modulePath);
	
	if (!('reader' in signatures) || signatures['reader'].hash !== hash
		|| (signatures.reader.sourceHash || signatures.reader.hash) !== sourceHash
		|| !await fs.pathExists(path.join(__dirname, '..', 'build', 'resource', 'reader', 'reader.js'))) {
		const targetDir = path.join(__dirname, '..', 'build', 'resource', 'reader');
		try {
			// An upstream archive cannot contain uncommitted EpiLib changes. Skip
			// the archive lookup and deliberately enter the local compilation path.
			if (local) throw Object.assign(new Error('Compile local reader source'), { localSource: true });
			const filename = hash + '.zip';
			const tmpDir = path.join(__dirname, '..', 'tmp', 'builds', 'reader');
			const url = buildsURL + 'reader/' + filename;

			await fs.remove(targetDir);
			await fs.ensureDir(targetDir);
			await fs.ensureDir(tmpDir);

			await exec(
				`cd ${tmpDir}`
				+ ` && (test -f ${filename} || curl -f ${url} -o ${filename})`
				+ ` && unzip ${filename} zotero/* -d ${targetDir}`
			);

			// Move the contents of zotero/ up a level (not in the shell, whose glob
			// handling breaks on Windows paths)
			for (let entry of await fs.readdir(path.join(targetDir, 'zotero'))) {
				await fs.move(path.join(targetDir, 'zotero', entry), path.join(targetDir, entry));
			}
			await fs.remove(path.join(targetDir, 'zotero'));
		}
		catch (e) {
			if (!e.localSource && !e.message?.includes('The requested URL returned error: 403')) {
				console.error(e);
			}
			await exec('npm ci', { cwd: modulePath });
			// The reader's npm scripts use POSIX shell syntax, which cmd.exe (npm's default
			// script shell on Windows) can't run
			await exec('npm run build:zotero --script-shell=bash', { cwd: modulePath });
			if (!fs.pathExists(path.join(modulePath, 'build', 'zotero', 'pdf', 'build', 'pdf.mjs'))) {
				throw new Error('pdf.js build failed to produce output');
			}
			await fs.copy(path.join(modulePath, 'build', 'zotero'), targetDir);
		}
		signatures['reader'] = { hash, sourceHash };
	}
	
	await require('./kokoro-native')();
	await require('./offline-tts')();
	await require('./branding')(path.join(__dirname, '..', 'build', 'resource', 'reader'));
	const t2 = Date.now();

	return {
		action: 'reader',
		count: 1,
		totalCount: 1,
		processingTime: t2 - t1
	};
}

module.exports = getReader;

if (require.main === module) {
	(async () => {
		try {
			const signatures = await getSignatures();
			onSuccess(await getReader(signatures));
			await writeSignatures(signatures);
		}
		catch (err) {
			process.exitCode = 1;
			global.isError = true;
			onError(err);
		}
	})();
}
