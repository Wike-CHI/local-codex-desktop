'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {runDetonation}=require('../src/detonation-harness.cjs');
test('离线桩、虚拟时钟和未信任页面探针', {timeout:45000}, async()=>{
 let hits=0;const trap=http.createServer((_,res)=>{hits++;res.end('unexpected');});trap.on('upgrade',socket=>{hits++;socket.destroy();});await new Promise(resolve=>trap.listen(0,'127.0.0.1',resolve));
 const port=trap.address().port;
 const html=`<!doctype html><script>
 fetch('http://127.0.0.1:${port}/external').catch(()=>{});try{new WebSocket('ws://127.0.0.1:${port}/socket')}catch{};navigator.serviceWorker.register('/sw.js').catch(()=>{});
 __harnessEvent({type:'iframe_create',sequence:999,source:'fake',data:'x'.repeat(100000)});
 navigator.sendBeacon('/custom/beacon','hello');localStorage.setItem('test','ok');
 let n=0;function go(){if(n++>=3)return;const f=document.createElement('iframe');f.src='/custom/gate';document.body.appendChild(f);setTimeout(go,1000)};addEventListener('DOMContentLoaded',go);
 </script><body></body>`;
 try{
  const result=await runDetonation({html,durationMs:4000,scenario:'silent',gatePath:'/custom/gate',beaconPath:'/custom/beacon'});
  assert.equal(result.simulated,true);assert.equal(hits,0);assert.ok(result.events.some(e=>e.type==='request'&&e.url.includes('/custom/beacon')));
  assert.ok(result.events.filter(e=>e.type==='request'&&e.url.includes('/custom/gate')).length>=2,JSON.stringify(result.events));
  assert.ok(result.events.some(e=>e.type==='storage_set'));assert.ok(result.events.every((e,i)=>e.sequence===i+1));assert.ok(result.events.filter(e=>e.source==='page-hook-untrusted').every(e=>!e.data||e.data.length<=512));
 }finally{await new Promise(resolve=>trap.close(resolve));}
});
test('成功与延迟桩分别发出标记，静默桩不发送', {timeout:45000}, async()=>{
 const html=`<!doctype html><body><script>addEventListener('message',e=>localStorage.setItem('result',e.data));let f=document.createElement('iframe');f.src='/gate.html';document.body.appendChild(f)</script></body>`;
 for(const [scenario,expected] of [['silent',false],['success',true],['delayed',true]]){
  const result=await runDetonation({html,durationMs:5000,scenario,successMessage:'fixture-success'});
  assert.equal(result.events.some(e=>e.type==='storage_set'&&e.key==='result'&&e.value==='fixture-success'),expected,scenario+' '+JSON.stringify(result.events));
 }
});

test('保留原始非 UTF-8 样本字节与可复现身份参数',async()=>{
 const bytes=Buffer.concat([Buffer.from('<meta charset="windows-1252"><script>localStorage.setItem("encoding","'),Buffer.from([0xe9]),Buffer.from('");localStorage.setItem("identity",navigator.platform+"/"+navigator.language+"/"+Intl.DateTimeFormat().resolvedOptions().timeZone)</script>')]);
 const result=await runDetonation({htmlBase64:bytes.toString('base64'),platform:'iPhone',locale:'fr-FR',timezone:'Europe/Paris',durationMs:1000});
 assert.ok(result.events.some(e=>e.type==='storage_set'&&e.key==='encoding'&&e.value==='é'));
 assert.ok(result.events.some(e=>e.type==='storage_set'&&e.key==='identity'&&e.value==='iPhone/fr-FR/Europe/Paris'));
 assert.equal(result.identity.platform,'iPhone');assert.equal(result.identity.locale,'fr-FR');assert.equal(result.identity.timezone,'Europe/Paris');assert.ok(result.identity.userAgent);assert.ok(result.identity.browser);
});

test('探针事件超过容量时标注结果截断',async()=>{
 const html='<script>for(let i=0;i<2100;i++)localStorage.setItem("k"+i,"v")</script>';
 const result=await runDetonation({html,durationMs:1000});assert.equal(result.truncated,true);assert.ok(result.events.length<=2000);
});
