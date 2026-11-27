'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {validateEndpoint}=require('../src/model-endpoint.cjs');
const {ModelSecret}=require('../src/model-secret.cjs');
const {startResponsesProxy}=require('../src/responses-proxy.cjs');
test('云服务仅允许无凭据及参数的远程 HTTPS，保留原有本机模式',()=>{
 assert.equal(validateEndpoint('https://gpu.example/v1/','cloud'),'https://gpu.example/v1');
 for(const url of ['http://gpu.example/v1','https://u:p@gpu.example/v1','https://gpu.example/v1?k=x','https://localhost/v1'])assert.throws(()=>validateEndpoint(url,'cloud'));
 assert.equal(validateEndpoint('http://127.0.0.1:1235/v1','local'),'http://127.0.0.1:1235/v1');assert.throws(()=>validateEndpoint('https://gpu.example/v1','local'));
});
test('密钥加密保存、绑定服务地址、留空保留、显式清除',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'model-secret-'));const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>Buffer.from(b).reverse().toString()};const store=new ModelSecret(path.join(dir,'key'),storage);
 try{store.save('https://one.example/v1','my-secret');assert.ok(!fs.readFileSync(store.file).includes(Buffer.from('my-secret')));assert.equal(store.keyFor('https://one.example/v1'),'my-secret');assert.equal(store.keyFor('https://two.example/v1'),'');store.save('https://two.example/v1','');assert.equal(store.keyFor('https://two.example/v1'),'');store.save('https://two.example/v1','new-secret');assert.equal(store.keyFor('https://one.example/v1'),'');store.save('https://two.example/v1',undefined,true);assert.equal(store.keyFor('https://two.example/v1'),'');}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('云 Responses 代理附加密钥，拒绝重定向且报错不反射密钥',async()=>{
 const original=global.fetch;let options;global.fetch=async(url,init)=>{options=init;return new Response('my-secret',{status:404});};const proxy=await startResponsesProxy('https://gpu.example/v1',{providerMode:'cloud',apiKey:'my-secret'});
 try{const response=await original(`${proxy.baseUrl}/responses`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({input:[]})});assert.equal(response.status,404);const body=await response.text();assert.match(body,/responses/);assert.ok(!body.includes('my-secret'));assert.equal(options.headers.authorization,'Bearer my-secret');assert.equal(options.redirect,'error');}finally{await proxy.close();global.fetch=original;}
});

test('普通聊天通过 Chat Completions 发送所选云密钥',async()=>{
 const {streamChat}=require('../src/lmstudio.cjs');const original=global.fetch;let request;
 global.fetch=async(url,init)=>{request={url,init};return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});};
 try{const result=await streamChat({settings:{providerMode:'cloud',baseUrl:'https://gpu.example/v1',apiKey:'secret',model:'test'},messages:[{role:'user',content:'hello'}],attachments:[],signal:AbortSignal.timeout(1000),onEvent:()=>{}});assert.equal(result.text,'ok');assert.equal(request.url,'https://gpu.example/v1/chat/completions');assert.equal(request.init.headers.Authorization,'Bearer secret');assert.equal(request.init.redirect,'error');}finally{global.fetch=original;}
});

test('云聊天错误不将上游回显的密钥传播到客户端',async()=>{
 const {streamChat}=require('../src/lmstudio.cjs');const original=global.fetch;global.fetch=async()=>new Response('data: {"error":{"message":"secret-123"}}\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
 try{await assert.rejects(()=>streamChat({settings:{providerMode:'cloud',baseUrl:'https://gpu.example/v1',apiKey:'secret-123',model:'m'},messages:[{role:'user',content:'hi'}],attachments:[],onEvent:()=>{}}),err=>!String(err).includes('secret-123')&&String(err).includes('错误'));}finally{global.fetch=original;}
});
test('云 Responses 过滤分片错误事件并保留正常事件',async()=>{
 const original=global.fetch;const enc=new TextEncoder();const data='event: response.created\ndata: {"type":"response.created","response":{"id":"ok"}}\n\nevent: response.failed\ndata: {"type":"response.failed","response":{"status":"failed","error":{"message":"secret-123"}}}\n\n';
 global.fetch=async()=>new Response(new ReadableStream({start(c){c.enqueue(enc.encode(data.slice(0,93)));c.enqueue(enc.encode(data.slice(93)));c.close();}}),{headers:{'content-type':'text/event-stream'}});const proxy=await startResponsesProxy('https://gpu.example/v1',{providerMode:'cloud',apiKey:'secret-123'});
 try{const response=await original(`${proxy.baseUrl}/responses`,{method:'POST',body:'{"input":[]}'});const text=await response.text();assert.match(text,/response.created/);assert.match(text,/模型服务报告请求错误/);assert.ok(!text.includes('secret-123'));}finally{await proxy.close();global.fetch=original;}
});
test('云 Responses 非流式成功状态中错误对象不透出',async()=>{
 const original=global.fetch;global.fetch=async()=>new Response(JSON.stringify({error:{message:'secret-123'}}),{headers:{'content-type':'application/json'}});const proxy=await startResponsesProxy('https://gpu.example/v1',{providerMode:'cloud',apiKey:'secret-123'});
 try{const response=await original(`${proxy.baseUrl}/responses`,{method:'POST',body:'{"input":[]}'});assert.equal(response.status,502);assert.ok(!(await response.text()).includes('secret-123'));}finally{await proxy.close();global.fetch=original;}
});

test('云 Responses 的 event:error 和无效数据均不转发内容',async()=>{
 const original=global.fetch;global.fetch=async()=>new Response('event: error\ndata: {"message":"secret-123"}\n\ndata: not-json-secret-123\n\n',{headers:{'content-type':'text/event-stream'}});const proxy=await startResponsesProxy('https://gpu.example/v1',{providerMode:'cloud',apiKey:'secret-123'});
 try{const res=await original(`${proxy.baseUrl}/responses`,{method:'POST',body:'{"input":[]}'});const text=await res.text();assert.ok(!text.includes('secret-123'));assert.match(text,/模型服务报告请求错误/);}finally{await proxy.close();global.fetch=original;}
});
test('云 Responses 普通非流式成功数据原样透传',async()=>{
 const original=global.fetch,body='{"id":"r1","status":"completed","output":[]}';global.fetch=async()=>new Response(body,{headers:{'content-type':'application/json'}});const proxy=await startResponsesProxy('https://gpu.example/v1',{providerMode:'cloud',apiKey:'secret-123'});
 try{const res=await original(`${proxy.baseUrl}/responses`,{method:'POST',body:'{"input":[]}'});assert.equal(await res.text(),body);}finally{await proxy.close();global.fetch=original;}
});

test('云 Responses 保留合法工具 schema 的 error 字段',async()=>{
 const original=global.fetch;const event={type:'response.created',response:{status:'in_progress',error:null,tools:[{type:'function',name:'report',parameters:{type:'object',properties:{error:{type:'string'}}}}]}};const body=`event: response.created\ndata: ${JSON.stringify(event)}\n\n`;
 global.fetch=async()=>new Response(body,{headers:{'content-type':'text/event-stream'}});const proxy=await startResponsesProxy('https://gpu.example/v1',{providerMode:'cloud',apiKey:'secret-123'});
 try{const res=await original(`${proxy.baseUrl}/responses`,{method:'POST',body:'{"input":[]}'});assert.equal(await res.text(),body);}finally{await proxy.close();global.fetch=original;}
});
