'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

/**
 * Exercise the actual launch scripts in a temporary checkout with spaces in
 * its path. Only the app executable is substituted: it records the exact path
 * used to start it, arguments, environment, and working directory. Merely
 * realpath-resolving the result in the assertion would conceal the Dock bug.
 */
function fixture(t) {
	const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'epilib launch ')));
	t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
	const root = path.join(folder, 'desktop checkout');
	const cwd = path.join(folder, 'launch directory');
	const bin = path.join(folder, 'tools');
	const macos = path.join(root, 'app/staging/EpiLib.app/Contents/MacOS');
	for (const dir of [cwd, bin, macos, path.join(root, 'scripts'), path.join(root, 'app/scripts'), path.join(root, 'test')]) {
		fs.mkdirSync(dir, { recursive: true });
	}
	for (const name of ['scripts/run.sh', 'app/scripts/build_and_run', 'test/runtests.sh']) {
		const source = path.resolve(__dirname, '../..', name);
		// Let the behavior assertion report an absent new launcher as a failure.
		if (fs.existsSync(source)) fs.copyFileSync(source, path.join(root, name));
	}
	const record = path.join(folder, 'launch.json');
	const recorder = path.join(folder, 'record.cjs');
	fs.writeFileSync(recorder, `
require('node:fs').writeFileSync(process.env.LAUNCH_RECORD, JSON.stringify({
	path: process.argv[2], args: process.argv.slice(3),
	noRemote: process.env.MOZ_NO_REMOTE, cwd: process.cwd()
}));
process.exit(Number(process.env.APP_EXIT || 0));
`);
	// Skip packaging in the native-runner fixture. Its real script still selects
	// the executable and arguments, but it never rebuilds or opens a real app.
	fs.writeFileSync(path.join(root, 'app/scripts/dir_build'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
	const executable = path.join(macos, 'zotero');
	fs.writeFileSync(executable, '#!/bin/bash\nexec "$TEST_NODE" "$RECORDER" "$0" "$@"\n', { mode: 0o755 });
	fs.symlinkSync('EpiLib.app', path.join(root, 'app/staging/Zotero.app'));
	fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\nprintf "%s\\n" Darwin\n', { mode: 0o755 });
	const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
		TEST_NODE: process.execPath, RECORDER: recorder, LAUNCH_RECORD: record };
	delete env.ZOTERO_PROFILE;
	delete env.MOZ_NO_REMOTE;
	return {
		root, cwd, executable,
		packageLegacy() {
			// Run the real packaging helper, starting with the old alias left by
			// earlier builds. This must upgrade that alias, not just a clean tree.
			const result = spawnSync('python3', [path.resolve(__dirname, '../../app/scripts/create_macos_compat_launcher.py'), path.join(root, 'app/staging')], { encoding: 'utf8' });
			assert.equal(result.status, 0, result.stderr);
		},
		run(script, args = [], overrides = {}) {
			const result = spawnSync('/bin/bash', [path.join(root, script), ...args], {
				cwd, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000
			});
			return { ...result, record: fs.existsSync(record) ? JSON.parse(fs.readFileSync(record)) : null };
		}
	};
}

test('development build-and-run uses the real EpiLib bundle instead of the Zotero alias', t => {
	const f = fixture(t);
	// The build wrapper consumes its own switches up to `--`; everything after
	// that separator belongs to the application rather than getopts.
	const result = f.run('app/scripts/build_and_run', ['-n', '--', '-profile', '/test/custom profile', '-datadir', '/test/custom data']);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.record.path, f.executable);
	assert.deepEqual(result.record.args, ['-debug-text', '-jsconsole', '-profile', '/test/custom profile', '-datadir', '/test/custom data']);
});

test('the exact legacy command starts EpiLib with unchanged arguments, environment and exit status', t => {
	const f = fixture(t);
	f.packageLegacy();
	const args = ['-profile', '/Volumes/Data/epilib profile', '-datadir', '/Volumes/Data/epilib data'];
	const result = f.run('app/staging/Zotero.app/Contents/MacOS/zotero', args, { MOZ_NO_REMOTE: '1', APP_EXIT: '37' });
	assert.equal(result.status, 37, result.stderr);
	assert.equal(result.record.path, f.executable, 'macOS must receive EpiLib.app, not the legacy bundle name');
	assert.deepEqual(result.record.args, args);
	assert.equal(result.record.noRemote, '1');
	assert.equal(result.record.cwd, f.cwd);
});

test('repeated packaging keeps the native binary intact and compatibility resource paths usable', t => {
	const f = fixture(t);
	const original = fs.readFileSync(f.executable);
	const resources = path.join(f.root, 'app/staging/EpiLib.app/Contents/Resources');
	fs.mkdirSync(resources);
	fs.writeFileSync(path.join(resources, 'fixture.txt'), 'resource');
	f.packageLegacy();
	f.packageLegacy();
	assert.deepEqual(fs.readFileSync(f.executable), original, 'The shipped native launcher must not be wrapped or overwritten');
	assert.equal(fs.readFileSync(path.join(f.root, 'app/staging/Zotero.app/Contents/Resources/fixture.txt'), 'utf8'), 'resource');
	assert.equal(fs.lstatSync(path.join(f.root, 'app/staging/Zotero.app')).isSymbolicLink(), false);
	const result = f.run('app/staging/Zotero.app/Contents/MacOS/zotero');
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.record.path, f.executable);
});

test('macOS resolves the legacy launch command to the EpiLib native bundle identity', { skip: process.platform !== 'darwin' }, t => {
	const f = fixture(t);
	const contents = path.dirname(path.dirname(f.executable));
	fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>zotero</string>
<key>CFBundleIdentifier</key><string>org.epilib.launch-fixture</string>
<key>CFBundleName</key><string>EpiLib</string>
<key>CFBundleDisplayName</key><string>EpiLib</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`);
	// A real Mach-O process observes its own Cocoa identity. Shell argv tests
	// alone cannot establish which bundle macOS associates with the process.
	// This app reads no user profiles and opens no windows or network sessions.
	const source = path.join(f.root, 'identity.m');
	fs.writeFileSync(source, `#import <AppKit/AppKit.h>
#include <unistd.h>
int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSBundle *bundle = NSBundle.mainBundle;
        NSDictionary *identity = @{
            @"bundle": bundle.bundlePath,
            @"name": NSRunningApplication.currentApplication.localizedName ?: @"",
            @"executable": bundle.executablePath
        };
        NSData *json = [NSJSONSerialization dataWithJSONObject:identity options:0 error:NULL];
        write(STDOUT_FILENO, json.bytes, json.length);
    }
    return 0;
}
`);
	const compile = spawnSync('xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', source, '-o', f.executable], { encoding: 'utf8', timeout: 60000 });
	assert.equal(compile.status, 0, compile.stderr);
	f.packageLegacy();
	const launch = spawnSync(path.join(f.root, 'app/staging/Zotero.app/Contents/MacOS/zotero'), [], { encoding: 'utf8', timeout: 15000 });
	assert.equal(launch.status, 0, launch.stderr);
	const identity = JSON.parse(launch.stdout);
	assert.equal(identity.bundle, path.dirname(contents));
	assert.equal(identity.name, 'EpiLib');
	assert.equal(identity.executable, f.executable);
});

test('standalone launcher preserves explicit profiles, data directories and arguments', t => {
	const f = fixture(t);
	const args = ['-profile', '/test/custom profile', '-datadir', '/test/custom data', '-url', 'zotero://select/library/items/ABCD1234'];
	const result = f.run('scripts/run.sh', args);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.record.path, f.executable);
	assert.deepEqual(result.record.args, args);
	assert.equal(result.record.noRemote, '1');
	assert.equal(result.record.cwd, f.cwd, 'Relative caller arguments must keep their original meaning');
});

test('launching through a symlinked checkout still passes the physical EpiLib path to macOS', t => {
	const f = fixture(t);
	const alias = path.join(f.cwd, 'checkout alias');
	fs.symlinkSync(f.root, alias);
	const result = f.run('../launch directory/checkout alias/scripts/run.sh');
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.record.path, f.executable);
});

test('no profile arguments means normal EpiLib defaults, with no hardcoded user directories', t => {
	const f = fixture(t);
	const result = f.run('scripts/run.sh');
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.record.args, []);
});

test('caller environment and app exit status survive the launcher', t => {
	const f = fixture(t);
	const result = f.run('scripts/run.sh', [], { MOZ_NO_REMOTE: '0', APP_EXIT: '37' });
	assert.equal(result.status, 37, result.stderr);
	assert.equal(result.record.noRemote, '0');
});

test('missing EpiLib build fails clearly instead of falling back to another Zotero installation', t => {
	const f = fixture(t);
	fs.unlinkSync(f.executable);
	const result = f.run('scripts/run.sh');
	assert.notEqual(result.status, 0);
	assert.equal(result.record, null);
	assert.match(result.stderr, /EpiLib.*rebuild/i);
});

test('native integration runner also launches the canonical EpiLib bundle', t => {
	const f = fixture(t);
	// This fake app does not create the native harness's success file, so the
	// runner exits 1 after launch. The recorded command proves which app it ran.
	const result = f.run('test/runtests.sh', ['reader'], { CI: '1', Z_EXECUTABLE: '' });
	assert.equal(result.status, 1, result.stderr);
	assert.ok(result.record, result.stderr);
	assert.equal(result.record.path, f.executable);
	assert.ok(result.record.args.includes('reader'));
	assert.equal(result.record.noRemote, '1');
});
