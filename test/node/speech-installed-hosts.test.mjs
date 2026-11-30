/** Trusted installed-model paths must be resolved without accepting content paths. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { KokoroNativeHost } from '../../resource/kokoro/host.mjs';
import { OfflineSpeechHost } from '../../resource/offline-tts/host.mjs';
for (const id of ['kokoro','kitten','pocket']) {
 test(`${id}: a late installation resolves through the injected trusted configuration`, async () => {
  let root='/profile/installed'; const messages=[];
  const worker={postMessage: message=>messages.push(message)};
  const config=()=>({modelPath:root+'/model.onnx',root,libraryPath:'/bundle/runtime.dylib'});
  const host=id==='kokoro' ? new KokoroNativeHost({workerFactory:()=>worker,configurationForModel:config})
   : new OfflineSpeechHost({workerFactory:()=>worker,configurationForEngine:config});
  root='/profile/newly-installed';
  const promise=host.request({operation:'initialize',...(id==='kokoro'?{}:{engine:id}),configuration:{root:'/evil',modelPath:'/evil'}});
  assert.equal(messages[0].configuration.root,root);
  assert.equal(messages[0].configuration.libraryPath,'/bundle/runtime.dylib');
  worker.onmessage({data:{id:messages[0].id,result:{}}}); await promise; host.close();
 });
}
