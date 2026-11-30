'use strict';
/**
 * Build the macOS inference bridge for both architectures using the pinned ORT
 * binaries already installed by the reader lockfile. Paths derive from this
 * script, so cloning EpiLib under another username needs no configuration.
 * Assets live outside omni.ja: the dynamic loader cannot open a library in a zip.
 */
const fs = require('fs-extra');
const path = require('node:path');
const { UniversalSpeechRuntime } = require('./speech-runtime');
const root = path.resolve(__dirname, '..');

/** Compile each architecture, combine it, and ship the exact matching model. */
async function buildNative() {
	if (process.platform !== 'darwin') return;
	const target = path.join(root, 'build/resource/kokoro-native');
	const source = path.join(root, 'tools/kokoro-native');
	const ort = path.join(root, 'reader/node_modules/onnxruntime-node');
	if (require(path.join(ort, 'package.json')).version !== '1.21.0') {
		throw new Error('Update native ONNX headers/tests before changing the runtime version');
	}
	await fs.ensureDir(target);
	const builder = new UniversalSpeechRuntime(target);
	const runtimes = Object.fromEntries([['arm64', 'arm64'], ['x86_64', 'x64']].map(([arch, directory]) =>
		[arch, path.join(ort, 'bin/napi-v3/darwin', directory, 'libonnxruntime.1.21.0.dylib')]));
	await builder.compileBridge({ name: 'libepilib-kokoro.dylib', source: path.join(source, 'kokoro.cpp'),
		linkArguments: arch => [runtimes[arch]] });
	builder.merge('libonnxruntime.1.21.0.dylib', Object.values(runtimes));
	if (process.env.EPILIB_SPEECH_TEST_ASSETS === '1') await fs.copy(path.join(root, 'reader/.kokoro-assets/model/onnx/model_quantized.onnx'), path.join(target, 'model.onnx'));
	else await fs.remove(path.join(target, 'model.onnx'));
	await fs.copy(path.join(source, 'vendor/ONNX-LICENSE.txt'), path.join(target, 'ONNX-LICENSE.txt'));
}
module.exports = buildNative;
if (require.main === module) buildNative().catch(error => { console.error(error); process.exitCode = 1; });
