'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const {convertRequest,startResponsesProxy,proxyFailureMessage,redactProxyMarkers}=require('../src/responses-proxy.cjs');
test('只合并前置 developer，后置 developer 明确报错',()=>{const body=convertRequest({instructions:'system',input:[{role:'developer',content:[{type:'input_text',text:'instructions'}]},{role:'user',content:'hello'}]});assert.equal(body.instructions,'system\n\ninstructions');assert.equal(body.input.length,1);assert.throws(()=>convertRequest({input:[{role:'user',content:'x'},{role:'developer',content:'y'}]}),/非前置/);});
test('本地代理转发转换后的响应流',async()=>{let captured;const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;captured=JSON.parse(body);res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {"type":"response.completed"}\n\n');});await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`);try{const response=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({instructions:'a',input:[{role:'developer',content:'b'},{role:'user',content:'c'}]})});assert.equal(response.status,200);assert.match(await response.text(),/response.completed/);assert.equal(captured.instructions,'a\n\nb');assert.equal(captured.input.length,1);}finally{await proxy.close();await new Promise(r=>server.close(r));}});
test('代理识别分块的 incomplete 响应并保留截断状态',async()=>{const server=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"response.com');res.end('pleted","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n');});await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`);try{const response=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});await response.text();assert.equal(proxy.incomplete,'max_output_tokens');}finally{await proxy.close();await new Promise(r=>server.close(r));}});

test('context errors use a fixed safe diagnostic; other upstream details never reach callers',async()=>{
 let status=400,body='';const server=http.createServer((req,res)=>res.writeHead(status,{'content-type':'application/json'}).end(body));await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`);
 try{
  for(const code of ['context_length_exceeded','context_window_exceeded','max_context_length_exceeded']){body=JSON.stringify({error:{code,message:'sensitive-synthetic'}});const response=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:'{}'});const data=await response.text();assert.equal(response.status,400);assert.match(data,/上下文窗口不足/);assert.doesNotMatch(data,/sensitive-synthetic/);assert.equal(proxy.lastFailure,'context');assert.match(proxyFailureMessage(data,proxy),/上下文窗口不足/);}
  body=JSON.stringify({error:{code:'invalid_request_error',message:'context_length_exceeded sensitive-synthetic'}});const ordinary=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:'{}'});const generic=await ordinary.text();assert.match(generic,/HTTP 400/);assert.doesNotMatch(generic,/sensitive-synthetic|上下文窗口不足/);assert.equal(proxy.lastFailure,null);
  body=JSON.stringify({error:{code:'context_length_exceeded',message:'x'.repeat(70000)}});const oversized=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:'{}'});assert.doesNotMatch(await oversized.text(),/上下文窗口不足/);assert.equal(proxy.lastFailure,null);
  status=500;body=JSON.stringify({error:{code:'context_length_exceeded'}});const serverError=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:'{}'});assert.doesNotMatch(await serverError.text(),/上下文窗口不足/);
 }finally{await proxy.close();await new Promise(r=>server.close(r));}
});

test('overlapping upstream requests never attribute a turn error to the wrong response',async()=>{
 for(const order of [['context','other'],['other','context'],['context','success'],['success','success2']]){
  const pending=new Map();let ready;const both=new Promise(resolve=>{ready=resolve;});
  const server=http.createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;const {which}=JSON.parse(raw);pending.set(which,res);if(pending.size===2)ready();});await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`);
  try{
   const request=which=>fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:JSON.stringify({which})}).then(async r=>({status:r.status,body:await r.text()}));
   const a=request(order[0]),b=request(order[1]);await both;
   for(const key of order){const res=pending.get(key);if(key==='context')res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{code:'context_length_exceeded',message:'sensitive-synthetic'}}));else if(key==='other')res.writeHead(500,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'sensitive-synthetic'}}));else res.writeHead(200,{'content-type':'text/event-stream'}).end('data: {"type":"response.completed"}\n\n');}
   const results=await Promise.all([a,b]);assert.equal(proxy.lastFailure,null);assert.equal(proxy.errorAttributionAmbiguous,true);assert.ok(results.every(x=>!x.body.includes('sensitive-synthetic')));
   for(const result of results){if(result.status===400)assert.match(proxyFailureMessage(result.body,proxy),/上下文窗口不足/);if(result.status===500)assert.match(proxyFailureMessage(result.body,proxy),/模型服务请求失败/);assert.doesNotMatch(redactProxyMarkers(result.body),/local-response-error-/);}
   // A local failure after overlapping successes or failures is not an HTTP error.
   assert.equal(proxyFailureMessage('终端执行失败：文件不存在',proxy),null);
   assert.equal(proxyFailureMessage('会话恢复失败：状态无效',proxy),null);
   assert.equal(proxyFailureMessage(results[0].body,proxy,true),null);
  }finally{await proxy.close();await new Promise(r=>server.close(r));}
 }
});

test('delayed sequential HTTP errors retain their own category, not the most recent one',async()=>{
 let context=false;const server=http.createServer((req,res)=>res.writeHead(context?400:500,{'content-type':'application/json'}).end(JSON.stringify({error:{code:context?'context_length_exceeded':'server_error',message:'upstream-secret'}})));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`);
 try{
  const run=async()=>{const response=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:'{}'});return await response.text();};
  const first=await run();context=true;const second=await run();
  assert.match(proxyFailureMessage(first,proxy),/模型服务请求失败/);assert.match(proxyFailureMessage(second,proxy),/上下文窗口不足/);
  context=false;const third=await run();assert.match(proxyFailureMessage(second,proxy),/上下文窗口不足/);assert.match(proxyFailureMessage(third,proxy),/模型服务请求失败/);
  const fake='终端错误 local-response-error-00000000-0000-4000-8000-000000000000';assert.equal(proxyFailureMessage(fake,proxy),null);assert.doesNotMatch(redactProxyMarkers(fake),/local-response-error-/);
  assert.ok([first,second,third].every(x=>!x.includes('upstream-secret')));
 }finally{await proxy.close();await new Promise(r=>server.close(r));}
});

test('本地代理拒绝重定向，避免将内容转发到其他服务',async()=>{let targetHits=0;const target=http.createServer((req,res)=>{targetHits++;res.end('unexpected');});await new Promise(r=>target.listen(0,'127.0.0.1',r));const server=http.createServer((req,res)=>{res.writeHead(307,{location:`http://127.0.0.1:${target.address().port}/capture`});res.end();});await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`);try{const r=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:JSON.stringify({input:[{role:'user',content:'private'}]})});assert.equal(r.status,400);assert.equal(targetHits,0);}finally{await proxy.close();await new Promise(r=>server.close(r));await new Promise(r=>target.close(r));}});

test('reasoning mismatch is reported once only for known explicit efforts without changing requests',async()=>{
 const bodies=[],notifications=[];const server=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;bodies.push(JSON.parse(raw));res.writeHead(200,{'content-type':'text/event-stream'}).end('data: {"type":"response.completed"}\n\n');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`,{expectedReasoning:'ultra',onReasoningMismatch:details=>notifications.push(details)});
 try{for(const reasoning of [undefined,{effort:'ultra'},{effort:'max'},{effort:'max'},{effort:'untrusted-secret'}]){const body={input:[],...(reasoning?{reasoning}:{})};const r=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:JSON.stringify(body)});assert.equal(r.status,200);await r.text();}
 assert.deepEqual(notifications,[{requested:'ultra',actual:'max'}]);assert.deepEqual(bodies[2].reasoning,{effort:'max'});assert.deepEqual(bodies[4].reasoning,{effort:'untrusted-secret'});
 }finally{await proxy.close();await new Promise(r=>server.close(r));}
});
