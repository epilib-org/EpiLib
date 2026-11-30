'use strict';
/**
 * Explicit fixture preparation for real native/offline tests. Normal builds do
 * not invoke this script. Cached inputs retain their SHA-256 pins, and production
 * app/build.sh removes fixture payloads even after a test build in this checkout.
 */
const fs = require('fs-extra'), path = require('node:path');
const root = path.resolve(__dirname, '../..');
async function prepare() {
 process.env.EPILIB_SPEECH_TEST_ASSETS = '1';
 await require('../../reader/scripts/prepare-kokoro.cjs').prepareAssets();
 await require('../../js-build/kokoro-native')();
 await require('../../js-build/offline-tts')();
 const target = path.join(root,'build/resource/speech-test-downloads');
 await fs.copy(path.join(root,'reader/.kokoro-assets'), path.join(target,'kokoro'));
 for (const file of require('../offline-tts/assets.json').filter(file => file.file !== 'runtime.tar.bz2')) {
  await fs.copy(path.join(root,'.offline-tts-assets',file.file),path.join(target,file.file));
 }
}
prepare().catch(error => { console.error(error); process.exitCode=1; });
