'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../src/store.cjs');
const {streamChat}=require('../src/lmstudio.cjs');

test('direct chat output setting persists and validates without breaking old settings',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'chat-output-setting-'));let store;
 try{store=new Store(root);assert.equal(store.settings().chatMaxOutputTokens,0);store.saveSettings({chatMaxOutputTokens:'16384'});assert.equal(store.settings().chatMaxOutputTokens,16384);store.close();store=new Store(root);assert.equal(store.settings().chatMaxOutputTokens,16384);for(const value of ['511','262145','1e4','1.2',-1])assert.throws(()=>store.saveSettings({chatMaxOutputTokens:value}),/输出上限/);store.saveSettings({chatMaxOutputTokens:''});assert.equal(store.settings().chatMaxOutputTokens,0);}finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('direct chat sends configured output budget and caps it for small or unknown windows',async()=>{
 const original=global.fetch;let body;const events=[];
 global.fetch=async(url,options)=>{if(String(url).endsWith('/chat/completions')){body=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');}return new Response('',{status:404});};
 const run=async settings=>{events.length=0;await streamChat({settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test',...settings},messages:[{role:'user',content:'hello'}],attachments:[],onEvent:e=>events.push(e)});return body.max_tokens;};
 try{assert.equal(await run({contextWindow:131072,chatMaxOutputTokens:16384}),16384);const inputTokens=Math.ceil(JSON.stringify([{role:'user',content:'hello'}]).length/0.75);assert.equal(await run({contextWindow:4096,chatMaxOutputTokens:16384}),4096-1024-inputTokens);assert.ok(events.some(e=>/输出上限已按/.test(e.text||'')));assert.equal(await run({chatMaxOutputTokens:16384}),16384);assert.ok(events.some(e=>/尽量保留历史/.test(e.text||'')));assert.equal(await run({contextWindow:131072}),4096);await assert.rejects(()=>run({contextWindow:131072,chatMaxOutputTokens:300000}),/输出上限/);}finally{global.fetch=original;}
});

test('reserves output while preserving current text and attachments despite rough estimates',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'chat-output-attachment-'));const file=path.join(root,'input.txt');fs.writeFileSync(file,'A'.repeat(1000));
 const original=global.fetch;let body;const events=[];global.fetch=async(_url,options)=>{body=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');};
 const settings={baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:8192,chatMaxOutputTokens:16384};
 try{
  await streamChat({settings,messages:[{role:'user',content:'x'.repeat(1100),attachments:[file]}],onEvent:e=>events.push(e)});
  assert.ok(body.max_tokens>=512 && body.max_tokens<6144);assert.equal(body.messages[0].content[0].text.length,1100);assert.match(body.messages[0].content[1].text,/AAAA/);assert.ok(events.some(e=>/输出上限已按/.test(e.text||'')));
  await streamChat({settings,messages:[{role:'user',content:'x'.repeat(6000)}],attachments:[],onEvent:()=>{}});assert.equal(body.max_tokens,512);assert.equal(body.messages[0].content.length,6000);
  const overhead=JSON.stringify([{role:'user',content:''}]).length;
  const boundary='x'.repeat(4992-overhead);
  await streamChat({settings,messages:[{role:'user',content:boundary}],attachments:[],onEvent:()=>{}});assert.equal(body.max_tokens,512);
  await streamChat({settings,messages:[{role:'user',content:boundary+'x'}],attachments:[],onEvent:()=>{}});assert.equal(body.max_tokens,512);assert.equal(body.messages[0].content,boundary+'x');
 }finally{global.fetch=original;fs.rmSync(root,{recursive:true,force:true});}
});

test('high output requests preserve recent dialogue and unfinished messages including attachments',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'chat-history-budget-'));const file=path.join(root,'previous.txt');fs.writeFileSync(file,'attachment-marker');
 const original=global.fetch;let request;let events=[];global.fetch=async(_url,options)=>{request=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');};
 const settings={baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:8192,chatMaxOutputTokens:16384};
 try{
  await streamChat({settings,messages:[{role:'user',content:'以前的问题'},{role:'assistant',content:'以前的回答'},{role:'user',content:'继续'}],attachments:[],onEvent:e=>events.push(e)});
  assert.deepEqual(request.messages.map(x=>x.content),['以前的问题','以前的回答','继续']);assert.ok(request.max_tokens<16384);
  events=[];
  await streamChat({settings,messages:[{role:'user',content:'旧问题'},{role:'assistant',content:'旧回答'},{role:'user',content:'未完成',attachments:[file]},{role:'user',content:'继续'}],attachments:[],onEvent:e=>events.push(e)});
  const json=JSON.stringify(request.messages);assert.match(json,/旧问题/);assert.match(json,/旧回答/);assert.match(json,/未完成/);assert.match(json,/attachment-marker/);assert.match(json,/继续/);
  assert.ok(request.max_tokens+1024+Math.ceil(JSON.stringify(request.messages).length/0.75)<=8192);
  events=[];await streamChat({settings,messages:[{role:'user',content:'a'.repeat(5000)},{role:'assistant',content:'旧答'},{role:'user',content:'最新问题'},{role:'assistant',content:'最新回答'},{role:'user',content:'继续'}],attachments:[],onEvent:e=>events.push(e)});
  assert.doesNotMatch(JSON.stringify(request.messages),/a{100}/);assert.match(JSON.stringify(request.messages),/最新问题/);assert.ok(events.some(e=>/省略/.test(e.text||'')));
 }finally{global.fetch=original;fs.rmSync(root,{recursive:true,force:true});}
});
