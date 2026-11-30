'use strict';
/**
 * Package fixed Kitten/Pocket assets and a universal macOS streaming bridge.
 * Native runtime downloads happen during build. Model fixtures require an explicit
 * test-assets flag; production users install models through Settings.
 * Every archive/voice is pinned by SHA-256; failed verification stops the build.
 * No developer paths or globally installed speech packages are required.
 */
const fs = require('fs-extra');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const manifest = require('../tools/offline-tts/assets.json');
const packages = require('../tools/offline-tts/packages.json');
const { UniversalSpeechRuntime } = require('./speech-runtime');

/** Copy reproducible assets, compile both CPU architectures, then sign locally. */
async function buildOfflineSpeech() {
	if (process.platform !== 'darwin') return;
	const cache = path.join(root, '.offline-tts-assets');
	const target = path.join(root, 'build/resource/offline-tts-native');
	await fs.ensureDir(cache); await fs.ensureDir(target);
	const includeModels = process.env.EPILIB_SPEECH_TEST_ASSETS === '1';
	for (const asset of manifest.filter(asset => includeModels || asset.file === 'runtime.tar.bz2')) {
		const file = path.join(cache, asset.file);
		if (!await fs.pathExists(file)) {
			execFileSync('curl', ['--fail', '--location', '--retry', '2', '--output', `${file}.part`, asset.url]);
			await fs.move(`${file}.part`, file, { overwrite: true });
		}
		if (crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex') !== asset.sha256) {
			throw new Error(`Offline speech asset checksum mismatch: ${asset.file}`);
		}
	}
	// Extract only verified upstream archives. Their versioned directories are
	// build cache entries; install just the runtime/model files required below.
	for (const { archive, directory } of packages.filter(pkg => includeModels || pkg.id === 'runtime')) {
		if (!await fs.pathExists(path.join(cache, directory))) execFileSync('tar', ['-xjf', path.join(cache, `${archive}.tar.bz2`), '-C', cache]);
	}
	for (const name of ['libsherpa-onnx-c-api.dylib', 'libonnxruntime.dylib']) {
		await fs.copy(path.join(cache, packages.find(entry => entry.id === 'runtime').directory, 'lib', name), path.join(target, name));
	}
	for (const { id, directory, files = [], references = [] } of packages) {
		if (id !== 'runtime' && !includeModels) { await fs.remove(path.join(target, id)); continue; }
		for (const file of files) await fs.copy(path.join(cache, directory, file), path.join(target, id, file));
		for (const voice of references) await fs.copy(path.join(cache, voice), path.join(target, id, voice));
	}
	const builder = new UniversalSpeechRuntime(target);
	await builder.compileBridge({ name: 'libepilib-offline-tts.dylib', source: path.join(root, 'tools/offline-tts/bridge.cpp'),
		linkArguments: () => ['-L', target, '-lsherpa-onnx-c-api', '-lonnxruntime'] });
	for (const name of ['libsherpa-onnx-c-api.dylib', 'libonnxruntime.dylib']) builder.sign(name);
	await fs.copy(path.join(root, 'tools/offline-tts/vendor/Sherpa-LICENSE.txt'), path.join(target, 'Sherpa-LICENSE.txt'));
	await fs.copy(path.join(root, 'tools/kokoro-native/vendor/ONNX-LICENSE.txt'), path.join(target, 'ONNX-LICENSE.txt'));
	await fs.copy(path.join(root, 'tools/offline-tts/NOTICES.md'), path.join(target, 'NOTICES.md'));
}
module.exports = buildOfflineSpeech;
if (require.main === module) buildOfflineSpeech().catch(error => { console.error(error); process.exitCode = 1; });
