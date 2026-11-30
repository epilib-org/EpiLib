'use strict';
/** Execute the actual incremental packager in isolated miniature checkouts. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const source = path.resolve(__dirname,'../..');
for (const payload of ['resource/reader/kokoro/model/config.json', 'resource/reader/kokoro/voices/af_heart.bin', 'resource/speech-test-downloads/pocket.tar.bz2']) {
 test(`incremental packaging cannot put ${payload} into the executable`, t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'epilib packaging ')); t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const dir of ['scripts','assets','mac','win','linux','modules','update-packaging','xulrunner','staging/Zotero.app/Contents/Resources/app']) fs.mkdirSync(path.join(root,'app',dir),{recursive:true});
  fs.mkdirSync(path.join(root,'tools/updates'),{recursive:true}); fs.writeFileSync(path.join(root,'tools/updates/harden-runtime.py'),'');
  for(const file of ['config.sh','build.sh','scripts/utils.sh','scripts/incremental_update']) fs.copyFileSync(path.join(source,'app',file),path.join(root,'app',file));
  fs.mkdirSync(path.join(root,'build/chrome'),{recursive:true}); fs.writeFileSync(path.join(root,'build/chrome/fixture.txt'),'baseline');
  fs.writeFileSync(path.join(root,'app/staging/Zotero.app/Contents/Resources/app/omni.ja'),Buffer.from('504b0506000000000000000000000000000000000000','hex'));
  execFileSync('/bin/bash',['-c','source "$1/app/scripts/utils.sh"; { printf "#format=2\\n#include_tests=0\\n#devtools=0\\n#app_hash=%s\\n" "$(generate_app_hash "$1/app")"; generate_build_manifest "$1/build"; } > "$1/app/staging/.build-manifest"','fixture',root]);
  const target=path.join(root,'build',payload); fs.mkdirSync(path.dirname(target),{recursive:true}); fs.writeFileSync(target,'optional data');
  const result=spawnSync('/bin/bash',[path.join(root,'app/scripts/incremental_update'),'-p','m'],{env:{...process.env,ZOTERO_TEST:'0'},encoding:'utf8'});
  assert.equal(result.status,2,result.stdout+result.stderr);
  assert.match(result.stderr,/Speech model payloads require a full rebuild/);
 });
}
