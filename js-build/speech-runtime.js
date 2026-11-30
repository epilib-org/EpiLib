'use strict';
const fs = require('fs-extra');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/**
 * Shared macOS runtime packaging policy. Engine builders supply source and link
 * dependencies; architecture selection, deployment target, rpath, universal
 * merging and ad-hoc signing remain consistent across models. run is injectable
 * for tests and always receives an argument array, never a shell command string.
 */
class UniversalSpeechRuntime {
	constructor(target, run = execFileSync) { this.target = target; this.run = run; }
	/** Sign both copied upstream runtimes and locally compiled bridges identically. */
	sign(name) { this.run('codesign', ['--force', '--sign', '-', path.join(this.target, name)]); }
	/** Merge prebuilt architecture slices (e.g. Kokoro's pinned ONNX runtime). */
	merge(name, inputs) {
		this.run('lipo', ['-create', ...inputs, '-output', path.join(this.target, name)]);
		this.sign(name);
	}
	/** Compile each ABI separately; a failed compile must never produce a release. */
	async compileBridge({ name, source, linkArguments }) {
		const parts = [];
		try {
			for (const arch of ['arm64', 'x86_64']) {
				const part = path.join(this.target, `bridge-${arch}.dylib`); parts.push(part);
				this.run('xcrun', ['clang++', '-std=c++17', '-O2', '-dynamiclib', '-arch', arch,
					'-mmacosx-version-min=13.3', source, ...linkArguments(arch),
					'-Wl,-rpath,@loader_path', `-Wl,-install_name,@rpath/${name}`, '-o', part], { stdio: 'inherit' });
			}
			this.merge(name, parts);
		}
		finally { for (const part of parts) await fs.remove(part); }
	}
}
module.exports = { UniversalSpeechRuntime };
