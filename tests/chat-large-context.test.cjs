'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {streamChat,attachmentsToContent}=require('../src/lmstudio.cjs');

test('llama context accepts large text and image, retains usable historical attachment',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chat-context-'));
  const old=path.join(dir,'old.txt'), image=path.join(dir,'image.png');
  fs.writeFileSync(old,'PREVIOUS_FILE_CONTENT');fs.writeFileSync(image,Buffer.from('iVBORw0KGgo=', 'base64'));
  let request;
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/api/v1/models'){res.writeHead(404);return res.end();}
    if(req.url==='/props'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({model_alias:'test',default_generation_settings:{n_ctx:262144}}));}
    req.setEncoding('utf8');let body='';for await(const c of req)body+=c;request=JSON.parse(body);
    res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const events=[];
    await streamChat({settings:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'test'},messages:[{role:'user',content:'first',attachments:[old]},{role:'assistant',content:'ok'},{role:'user',content:'中'.repeat(80000),attachments:[image]}],onEvent:e=>events.push(e)});
    assert.match(JSON.stringify(request.messages),/PREVIOUS_FILE_CONTENT/);
    assert.equal(request.messages.at(-1).content[0].text.length,80000);
    assert.equal(request.messages.at(-1).content[1].type,'image_url');
    assert.equal(events.some(e=>/省略/.test(e.text||'')),false);
  }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
});

test('unknown model context reports fallback and accepts a single image',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chat-image-'));const image=path.join(dir,'i.png');fs.writeFileSync(image,'image');
 const original=global.fetch;const events=[];
 global.fetch=async(url,options)=>{if(String(url).endsWith('/chat/completions'))return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');return new Response('',{status:404});};
 try{await streamChat({settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test'},messages:[{role:'user',content:'hi',attachments:[image]}],onEvent:e=>events.push(e)});assert.ok(events.some(e=>/尽量保留历史/.test(e.text||'')));}finally{global.fetch=original;fs.rmSync(dir,{recursive:true,force:true});}
});

test('unknown window preserves long history and never retries context errors',async()=>{
 const original=global.fetch;let calls=0,sent;const events=[];
 global.fetch=async(url,options)=>{if(!String(url).endsWith('/chat/completions'))return new Response('',{status:404});calls++;sent=JSON.parse(options.body);return new Response(JSON.stringify({error:{code:'context_length_exceeded'}}),{status:400});};
 try{await assert.rejects(streamChat({settings:{baseUrl:'https://example.test/v1',model:'test'},messages:[{role:'user',content:'a'.repeat(18000)},{role:'assistant',content:'b'.repeat(15000)},{role:'user',content:'current'}],onEvent:e=>events.push(e)}),/上下文窗口不足/);assert.equal(calls,1);assert.equal(sent.messages.length,3);assert.equal(sent.messages[0].content.length,18000);assert.equal(sent.max_tokens,2048);assert.ok(events.some(e=>/服务仍可能报告上下文不足/.test(e.text||'')));}finally{global.fetch=original;}
});

test('unknown window bounds serialized requests and retains the newest complete turns',async()=>{
 const original=global.fetch;let body;const events=[];
 global.fetch=async(url,options)=>{if(!String(url).endsWith('/chat/completions'))return new Response('',{status:404});body=options.body;return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');};
 try{const messages=[];for(let i=0;i<10;i++){messages.push({role:'user',content:`turn${i}:`+'中'.repeat(1000000)},{role:'assistant',content:'ok'});}messages.push({role:'user',content:'current'});await streamChat({settings:{baseUrl:'https://example.test/v1',model:'test'},messages,onEvent:e=>events.push(e)});const sent=JSON.parse(body);assert.ok(Buffer.byteLength(body)<=24*1024*1024);assert.ok(sent.messages.some(m=>m.content.startsWith('turn9:')));assert.ok(!sent.messages.some(m=>m.content.startsWith('turn0:')));assert.ok(events.some(e=>/省略/.test(e.text||'')));}finally{global.fetch=original;}
});

test('unknown window preserves unfinished turns and available attachments',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chat-unknown-'));const file=path.join(dir,'old.txt');fs.writeFileSync(file,'prior-attachment');const original=global.fetch;let sent;
 global.fetch=async(url,options)=>{if(!String(url).endsWith('/chat/completions'))return new Response('',{status:404});sent=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');};
 try{await streamChat({settings:{baseUrl:'https://example.test/v1',model:'test'},messages:[{role:'user',content:'previous',attachments:[file]},{role:'user',content:'continue'}],onEvent:()=>{}});assert.match(JSON.stringify(sent.messages),/prior-attachment/);assert.match(JSON.stringify(sent.messages),/continue/);fs.unlinkSync(file);await assert.rejects(streamChat({settings:{baseUrl:'https://example.test/v1',model:'test'},messages:[{role:'user',content:'previous',attachments:[file]},{role:'user',content:'continue'}],onEvent:()=>{}}),/附件不可用/);}finally{global.fetch=original;fs.rmSync(dir,{recursive:true,force:true});}
});

test('partial and length replies preserve unfinished requests in known and unknown windows',async()=>{
 const original=global.fetch;let sent;global.fetch=async(url,options)=>{if(!String(url).endsWith('/chat/completions'))return new Response('',{status:404});sent=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');};
 try{for(const contextWindow of [undefined,4096]){const messages=[{role:'user',content:'old'.repeat(3000)},{role:'assistant',content:'done'},{role:'user',content:'pending-one'},{role:'assistant',content:'partial',interrupted:true},{role:'user',content:'pending-two'},{role:'assistant',content:'short',finishReason:'length'},{role:'user',content:'continue'}];await streamChat({settings:{baseUrl:'https://example.test/v1',model:'test',contextWindow},messages,onEvent:()=>{}});const text=JSON.stringify(sent.messages);for(const value of ['pending-one','partial','pending-two','short','continue'])assert.ok(text.includes(value));}}finally{global.fetch=original;}
});

test('rough estimate never rejects current or pending user text before the server',async()=>{
 const original=global.fetch,events=[];let sent;
 global.fetch=async(url,options)=>{if(String(url).endsWith('/chat/completions')){sent=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');}return new Response('',{status:404});};
 try{const first='a'.repeat(100000),second='b'.repeat(100000);await streamChat({settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:131072},messages:[{role:'user',content:first},{role:'user',content:second}],onEvent:e=>events.push(e)});assert.match(JSON.stringify(sent.messages),new RegExp('a{100}'));assert.equal(sent.messages[0].content.map(x=>x.text).join('').length,200000);assert.ok(events.some(e=>/估算可能不准确/.test(e.text||'')));assert.ok(sent.max_tokens>=512);}finally{global.fetch=original;}
});

test('128k configured window sends 100k ASCII despite conservative character estimate',async()=>{
 const original=global.fetch;let sent;global.fetch=async(url,options)=>{if(String(url).endsWith('/chat/completions')){sent=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');}return new Response('',{status:404});};
 try{await streamChat({settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:131072},messages:[{role:'user',content:'x'.repeat(100000)}],onEvent:()=>{}});assert.equal(sent.messages[0].content.length,100000);}finally{global.fetch=original;}
});

test('model context errors use a fixed diagnostic without exposing upstream content',async()=>{
 const original=global.fetch;global.fetch=async(url)=>String(url).endsWith('/chat/completions')?new Response(JSON.stringify({error:{code:'context_length_exceeded',message:'SECRET-UPSTREAM'}}),{status:400}):new Response('',{status:404});
 try{await assert.rejects(streamChat({settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test'},messages:[{role:'user',content:'hi'}],onEvent:()=>{}}),error=>/上下文窗口不足/.test(error.message)&&!error.message.includes('SECRET-UPSTREAM'));}finally{global.fetch=original;}
});

test('text attachments reject invalid UTF-8 and preserve a valid BOM',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chat-utf8-'));try{const file=path.join(dir,'text.txt');fs.writeFileSync(file,Buffer.from([97,255,98]));assert.throws(()=>attachmentsToContent('x',[file]),/UTF-8/);fs.writeFileSync(file,Buffer.from([0xef,0xbb,0xbf,97]));assert.ok(attachmentsToContent('x',[file])[1].text.endsWith('\ufeffa'));}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('split credential is withheld across chunks and clears partial output',async()=>{
 const original=global.fetch,key='synthetic-SUPERSECRET-987654',events=[];let cancelled=false;
 const frames=['hello synthetic-SUPER','SECRET-987654'];
 global.fetch=async(url)=>String(url).endsWith('/chat/completions')?new Response(new ReadableStream({start(c){for(const value of frames)c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:value}}]})+'\n\n'));},cancel(){cancelled=true;}})):new Response('',{status:404});
 try{await assert.rejects(streamChat({settings:{baseUrl:'https://example.test/v1',model:'test',providerMode:'cloud',apiKey:key,contextWindow:8192},messages:[{role:'user',content:'hi'}],onEvent:e=>events.push(e)}),/包含连接凭据/);assert.ok(cancelled);assert.ok(events.some(e=>e.type==='replace'&&e.text===''));assert.ok(!JSON.stringify(events).includes(key));assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),'hello ');}finally{global.fetch=original;}
});

test('fragmented DONE terminates an open response and still requires a finish reason',async()=>{
 const original=global.fetch;let cancelled=0;let withFinish=true;
 global.fetch=async(url)=>String(url).endsWith('/chat/completions')?new Response(new ReadableStream({start(c){const frame='data: '+JSON.stringify({choices:[{delta:{content:'ok'},...(withFinish?{finish_reason:'stop'}:{})}]})+'\n\ndata: [DONE]\n\n';for(const part of [frame.slice(0,7),frame.slice(7,-5),frame.slice(-5)])c.enqueue(new TextEncoder().encode(part));},cancel(){cancelled++;}})):new Response('',{status:404});
 try{const args={settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:8192},messages:[{role:'user',content:'hi'}],onEvent:()=>{}};assert.equal((await streamChat(args)).text,'ok');withFinish=false;await assert.rejects(streamChat(args),/完成前中断/);assert.equal(cancelled,2);}finally{global.fetch=original;}
});

test('oversized SSE event is rejected without waiting for EOF',async()=>{
 const original=global.fetch;let cancelled=false;global.fetch=async(url)=>String(url).endsWith('/chat/completions')?new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+ 'x'.repeat(2*1024*1024)));},cancel(){cancelled=true;}})):new Response('',{status:404});
 try{await assert.rejects(streamChat({settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:8192},messages:[{role:'user',content:'hi'}],onEvent:()=>{}}),/事件超过大小限制/);assert.ok(cancelled);}finally{global.fetch=original;}
});

test('finish reason accepts only supported fixed values and never reflects upstream secrets',async()=>{
 const original=global.fetch;let reason='synthetic-unsafe-finish';global.fetch=async(url)=>String(url).endsWith('/chat/completions')?new Response('data: '+JSON.stringify({choices:[{delta:{content:'ok'},finish_reason:reason}]})+'\n\ndata: [DONE]\n\n'):new Response('',{status:404});
 try{const args={settings:{baseUrl:'http://127.0.0.1:9/v1',model:'test',contextWindow:8192},messages:[{role:'user',content:'hi'}],onEvent:()=>{}};await assert.rejects(streamChat(args),e=>/不受支持/.test(e.message)&&!e.message.includes(reason));for(reason of ['stop','length'])assert.equal((await streamChat(args)).finishReason,reason);reason='content_filter';await assert.rejects(streamChat(args),/内容过滤/);for(reason of ['tool_calls','function_call'])await assert.rejects(streamChat(args),/直接聊天不支持执行工具/);}finally{global.fetch=original;}
});
