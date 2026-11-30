const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { UniversalSpeechRuntime } = require('../speech-runtime');

/** Run the production build coordinator while recording compiler/signing calls. */
test('all engines use one universal compile/link/sign pipeline with argument-safe paths', async () => {
 const target = await fs.mkdtemp(path.join(os.tmpdir(), 'epilib speech '));
 const calls = [];
 try {
  const builder = new UniversalSpeechRuntime(target, (command, args) => calls.push({ command, args }));
  await builder.compileBridge({ name: 'model.dylib', source: '/source with spaces/bridge.cpp',
   linkArguments: arch => ['/runtime/' + arch + '/runtime.dylib'] });
  assert.deepEqual(calls.filter(c => c.command === 'xcrun').map(c => c.args[c.args.indexOf('-arch') + 1]), ['arm64', 'x86_64']);
  assert.ok(calls.filter(c => c.command === 'xcrun').every(c => c.args.includes('/source with spaces/bridge.cpp')));
  assert.equal(calls.at(-2).command, 'lipo'); assert.equal(calls.at(-1).command, 'codesign');
  assert.equal(calls.at(-1).args.at(-1), path.join(target, 'model.dylib'));
 } finally { await fs.rm(target, { recursive: true, force: true }); }
});

test('compiler failure stops before merge/signing and is reported to the caller', async () => {
 const calls = [];
 const builder = new UniversalSpeechRuntime('/unused', (command) => { calls.push(command); throw new Error('Compiler failed'); });
 await assert.rejects(builder.compileBridge({ name: 'fixture', source: 'fixture.cpp', linkArguments: () => [] }), /Compiler failed/);
 assert.deepEqual(calls, ['xcrun']);
});
