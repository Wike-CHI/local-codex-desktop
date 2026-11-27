'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createTransport,a2uiPart,applyA2uiPart,EXTENSION}=require('../src/a2a-transport.cjs');
async function server(handler){const s=http.createServer(handler);await new Promise(r=>s.listen(0,'127.0.0.1',r));return {url:`http://127.0.0.1:${s.address().port}/rpc`,close:()=>new Promise(r=>s.close(r))};}
async function request(req){let body='';for await(const c of req)body+=c;return JSON.parse(body);}
test('A2A 0.3 stream keeps endpoint credentials, metadata and ordered frames separate',async()=>{
 const seen=[];const make=name=>server(async(req,res)=>{const body=await request(req),m=body.params?.message;if(body.jsonrpc!=='2.0'||body.method!=='message/stream'||typeof body.id!=='string'||m?.kind!=='message'||m.role!=='user'||typeof m.messageId!=='string'||!Array.isArray(m.parts)||!m.parts.length||m.parts.some(p=>!['text','data'].includes(p.kind))){res.writeHead(400);return res.end();}seen.push({name,body,auth:req.headers.authorization,extension:req.headers['x-a2a-extensions']});res.writeHead(200,{'content-type':'text/event-stream'});const frame=x=>'data: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result:x})+'\r\n\r\n';const bytes=Buffer.from(frame({kind:'message',parts:[{kind:'text',text:'你好'}]})+frame({kind:'status-update',final:true}));res.write(bytes.subarray(0,bytes.indexOf(Buffer.from('你好'))+1));res.end(bytes.subarray(bytes.indexOf(Buffer.from('你好'))+1));});
 const a=await make('a'),b=await make('b');try{
  const agentA=createTransport({url:a.url,bearer:'synthetic-A'}),agentB=createTransport({url:b.url,bearer:'synthetic-B'});
  const metadata={a2uiRendererDataModel:{version:'1.0',surfaces:{a:{field:'one'}}}};
  const results=[];for await(const e of agentA.stream({text:'hello',metadata,messages:[{version:'1.0',action:{name:'go'}}]}))results.push(e);
  for await(const _ of agentB.stream({text:'other'})){};
  assert.equal(results.length,2);assert.equal(results[0].parts[0].text,'你好');assert.equal(results[1].final,true);
  assert.equal(seen[0].auth,'Bearer synthetic-A');assert.equal(seen[1].auth,'Bearer synthetic-B');assert.equal(seen[0].extension,EXTENSION);assert.equal(seen[0].body.method,'message/stream');assert.deepEqual(seen[0].body.params.message.metadata,metadata);assert.deepEqual(seen[1].body.params.message.metadata,{});assert.equal(seen[0].body.params.message.parts[1].metadata.mimeType,'application/a2ui+json');
 }finally{await a.close();await b.close();}
});
test('single chunk may contain multiple bounded SSE frames and CR separators',async()=>{
 const create=(length,separator)=>async(_url,options)=>{const id=JSON.parse(options.body).id,frame='data: '+JSON.stringify({jsonrpc:'2.0',id,result:{text:'x'.repeat(length)}})+separator+separator;return new Response(frame+frame,{headers:{'content-type':'text/event-stream'}});};
 let count=0;for await(const _ of createTransport({url:'http://127.0.0.1/rpc',fetchImpl:create(550*1024,'\r')}).stream({text:'x'}))count++;assert.equal(count,2);
 await assert.rejects(async()=>{for await(const _ of createTransport({url:'http://127.0.0.1/rpc',fetchImpl:create(1024*1024,'\n')}).stream({text:'x'})){}},/超过限制/);
});
test('connection and idle timeout reject, and unsuccessful response body is cancelled',async()=>{
 let cancelled=false;
 const failed=async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),{status:401});
 await assert.rejects(async()=>{for await(const _ of createTransport({url:'http://127.0.0.1/rpc',fetchImpl:failed}).stream({text:'x'})){}},/401/);await new Promise(r=>setTimeout(r,0));assert.equal(cancelled,true);
 cancelled=false;const wrongType=async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{'content-type':'application/json'}});
 await assert.rejects(async()=>{for await(const _ of createTransport({url:'http://127.0.0.1/rpc',fetchImpl:wrongType}).stream({text:'x'})){}},/SSE/);await new Promise(r=>setTimeout(r,0));assert.equal(cancelled,true);
 const hang=(_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 await assert.rejects(async()=>{for await(const _ of createTransport({url:'http://127.0.0.1/rpc',fetchImpl:hang,connectTimeoutMs:20}).stream({text:'x'})){}},/连接超时/);
 const s=await server(async(req,res)=>{await request(req);res.writeHead(200,{'content-type':'text/event-stream'});res.write(': keepalive\n\n');});
 try{await assert.rejects(async()=>{for await(const _ of createTransport({url:s.url,idleTimeoutMs:30}).stream({text:'x'})){}},/abort|空闲超时/i);}finally{s.close();}
});
test('idle timeout counts network wait, not slow consumer processing',async()=>{
 const s=await server(async(req,res)=>{const body=await request(req),frame=n=>'data: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result:{index:n}})+'\n\n';res.writeHead(200,{'content-type':'text/event-stream'});res.write(frame(1));setTimeout(()=>res.end(frame(2)),10);});
 try{const iter=createTransport({url:s.url,idleTimeoutMs:50}).stream({text:'x'});assert.equal((await iter.next()).value.index,1);await new Promise(r=>setTimeout(r,150));assert.equal((await iter.next()).value.index,2);assert.equal((await iter.next()).done,true);}finally{await s.close();}
});
test('abort while consuming a batch prevents delivery of already buffered frames',async()=>{
 const fetchImpl=async(_url,options)=>{const id=JSON.parse(options.body).id,frame=n=>'data: '+JSON.stringify({jsonrpc:'2.0',id,result:{index:n}})+'\n\n';return new Response(frame(1)+frame(2),{headers:{'content-type':'text/event-stream'}});};
 const controller=new AbortController(),iter=createTransport({url:'http://127.0.0.1/rpc',fetchImpl}).stream({text:'x',signal:controller.signal});assert.equal((await iter.next()).value.index,1);controller.abort();await assert.rejects(iter.next(),{name:'AbortError'});
});
test('a valid frame is delivered before a later invalid frame in the same chunk',async()=>{
 const fetchImpl=async(_url,options)=>{const id=JSON.parse(options.body).id;return new Response('data: '+JSON.stringify({jsonrpc:'2.0',id,result:{index:1}})+'\n\ndata: invalid-json\n\n',{headers:{'content-type':'text/event-stream'}});};
 const iter=createTransport({url:'http://127.0.0.1/rpc',fetchImpl}).stream({text:'x'});
 assert.equal((await iter.next()).value.index,1);
 await assert.rejects(iter.next(),/JSON/);
});
test('valid frame precedes invalid UTF-8 in one chunk without loss',async()=>{
 const fetchImpl=async(_url,options)=>{const id=JSON.parse(options.body).id,good=Buffer.from('data: '+JSON.stringify({jsonrpc:'2.0',id,result:{text:'你好'}})+'\n\n');return new Response(Buffer.concat([good,Buffer.from('data: '),Buffer.from([0xc3,0x28]),Buffer.from('\n\n')]),{headers:{'content-type':'text/event-stream'}});};
 const iter=createTransport({url:'http://127.0.0.1/rpc',fetchImpl}).stream({text:'x'});assert.equal((await iter.next()).value.text,'你好');await assert.rejects(iter.next(),/encoded data|encoding/i);
});
test('stream limit is enforced after already complete frames have been yielded',async()=>{
 const fetchImpl=async(_url,options)=>{const id=JSON.parse(options.body).id,good='data: '+JSON.stringify({jsonrpc:'2.0',id,result:{index:1}})+'\n\n',comment=':'+('x'.repeat(1024*1024-10))+'\n\n';return new Response(good+comment.repeat(9),{headers:{'content-type':'text/event-stream'}});};
 const iter=createTransport({url:'http://127.0.0.1/rpc',fetchImpl}).stream({text:'x'});assert.equal((await iter.next()).value.index,1);await assert.rejects(iter.next(),/响应流超过限制/);
});
test('many valid empty SSE lines are scanned in linear work and can be cancelled',async()=>{
 let tracked,scanWork=0;const original=Buffer.prototype.indexOf;
 const fetchImpl=async(_url,options)=>{const id=JSON.parse(options.body).id;tracked=Buffer.from('\n'.repeat(400000)+'data: '+JSON.stringify({jsonrpc:'2.0',id,result:{index:1}})+'\n\n');return {ok:true,headers:new Headers({'content-type':'text/event-stream'}),body:new ReadableStream({start(controller){controller.enqueue(tracked);controller.close();}})};};
 Buffer.prototype.indexOf=function(value,offset,...args){const result=original.call(this,value,offset,...args);if(tracked&&this.buffer===tracked.buffer&&this.byteOffset===tracked.byteOffset&&this.length===tracked.length&&(value===10||value===13)){const start=typeof offset==='number'?offset:0;scanWork+=(result<0?this.length:result+1)-start;}return result;};
 try{const iter=createTransport({url:'http://127.0.0.1/rpc',fetchImpl}).stream({text:'x'});assert.equal((await iter.next()).value.index,1);assert.equal((await iter.next()).done,true);assert.ok(scanWork>0&&scanWork<=3*tracked.length,`scanned ${scanWork} bytes for ${tracked.length} bytes`);}finally{Buffer.prototype.indexOf=original;}
 const controller=new AbortController(),iter=createTransport({url:'http://127.0.0.1/rpc',fetchImpl}).stream({text:'x',signal:controller.signal});setTimeout(()=>controller.abort(),1);await assert.rejects(iter.next(),{name:'AbortError'});
});
test('individual A2UI application failures do not skip later messages',async()=>{const applied=[],errors=[];await applyA2uiPart(a2uiPart([{n:1},{n:2},{n:3}]),x=>{if(x.n===2)throw Error('bad');applied.push(x.n);},(_e,i)=>errors.push(i));assert.deepEqual(applied,[1,3]);assert.deepEqual(errors,[1]);await assert.rejects(()=>applyA2uiPart({kind:'data',metadata:{mimeType:'application/a2ui+json'},data:{}},()=>{}),/DataPart/);});
test('rejects unsafe endpoints, redirect, malformed frames, truncation and supports cancellation',async()=>{
 assert.throws(()=>createTransport({url:'http://example.com/rpc'}),/地址/);assert.throws(()=>createTransport({url:'https://example.com/?token=secret'}),/地址/);assert.throws(()=>createTransport({url:'https://user:pass@example.com/'}),/地址/);
 const s=await server(async(req,res)=>{const data=await request(req);if(req.url==='/redirect'){res.writeHead(302,{location:'http://127.0.0.1:1/'});return res.end();}if(req.url==='/hang'){res.writeHead(200,{'content-type':'text/event-stream'});res.write(': wait\n\n');return;}res.writeHead(200,{'content-type':'text/event-stream'});if(req.url==='/bad')return res.end('data: nope\n\n');res.end('data: '+JSON.stringify({jsonrpc:'2.0',id:data.id,result:{kind:'message'}}));});
 async function drain(url,signal){for await(const _ of createTransport({url}).stream({text:'x',signal})){} }
 try{const base=s.url.replace('/rpc','');await assert.rejects(drain(base+'/redirect'));await assert.rejects(drain(base+'/bad'),/JSON/);await assert.rejects(drain(base+'/truncated'),/提前结束/);const controller=new AbortController();const pending=drain(base+'/hang',controller.signal);setTimeout(()=>controller.abort(),100);await assert.rejects(pending,{name:'AbortError'});}finally{s.close();}
});
