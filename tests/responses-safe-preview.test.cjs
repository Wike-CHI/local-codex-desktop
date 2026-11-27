'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createSafePreview}=require('../src/responses-safe-preview.cjs');
const frame=(x,sep='\n')=>`data: ${JSON.stringify(x)}${sep}${sep}`;
test('previews safe text before completion while retaining a potential secret prefix across items',()=>{
 const output=[],p=createSafePreview({secrets:['synthetic-secret'],emit:x=>output.push(x)});
 const add=id=>frame({type:'response.output_item.added',item:{id,type:'message',role:'assistant'}},'\r');
 const delta=(id,text)=>frame({type:'response.output_text.delta',item_id:id,delta:text},'\r');
 const input=Buffer.from(add('a')+delta('a','你好 safe synthetic-')+add('b')+delta('b','secret'));
 for(const b of input)p.write(Buffer.from([b]));
 assert.ok(output.includes('你好 safe '));assert.ok(output.every(x=>!x.includes('synthetic-secret')));assert.equal(output.at(-1),'');
});
test('incomplete secret prefix is not exposed before a complete audit and cancellation clears preview',()=>{
 const output=[],p=createSafePreview({secrets:['secret'],emit:x=>output.push(x)});
 p.write(Buffer.from(frame({type:'response.output_item.added',item:{id:'a',type:'message',role:'assistant'}})+frame({type:'response.output_text.delta',item_id:'a',delta:'hello sec'})));
 assert.deepEqual(output,['hello ']);p.close();p.write(Buffer.from(frame({type:'response.output_text.delta',item_id:'a',delta:'ret'})));assert.equal(output.at(-1),'');
});
test('malformed UTF-8 and unknown item never reach UI',()=>{
 const output=[],p=createSafePreview({secrets:['secret'],emit:x=>output.push(x)});p.write(Buffer.from([0xff]));assert.deepEqual(output,['']);
 const next=[],q=createSafePreview({secrets:['secret'],emit:x=>next.push(x)});q.write(Buffer.from(frame({type:'response.output_text.delta',item_id:'unknown',delta:'secret'})));assert.deepEqual(next,['']);
});
test('terminal, done, and duplicate identities reject later deltas',()=>{
 const added={type:'response.output_item.added',item:{id:'a',type:'message',role:'assistant'}};
 for(const bad of [{type:'response.completed'},'[DONE]',added,{type:'response.output_item.done',item:{id:'a'}}]){
  const output=[],p=createSafePreview({secrets:['secret'],emit:x=>output.push(x)});p.write(Buffer.from(frame(added)));p.write(Buffer.from(bad==='[DONE]'?'data: [DONE]\n\n':frame(bad)));p.write(Buffer.from(frame({type:'response.output_text.delta',item_id:'a',delta:'late'})));assert.ok(!output.some(x=>x.includes('late')));p.close();
 }
});
test('error event labels, inconsistent labels, duplicate event fields and failure status close before publishing',()=>{
 const add={type:'response.output_item.added',item:{id:'a',type:'message',role:'assistant'}};
 for(const input of [`event: error\ndata: ${JSON.stringify(add)}\n\n`,`event: response.failed\ndata: ${JSON.stringify(add)}\n\n`,`event: wrong\ndata: ${JSON.stringify(add)}\n\n`,`event: response.output_item.added\nevent: response.output_item.added\ndata: ${JSON.stringify(add)}\n\n`,frame({...add,status:'failed'}),frame({...add,response:{status:'failed'}})]){
  const seen=[],p=createSafePreview({secrets:['secret'],emit:x=>seen.push(x)});p.write(Buffer.from(input+frame({type:'response.output_text.delta',item_id:'a',delta:'must not appear'})));assert.ok(seen.every(x=>!x.includes('must not appear')));assert.equal(seen.at(-1),'');
 }
});
test('many tiny deltas have bounded preview traffic and close cancels pending flush',async()=>{
 const output=[],p=createSafePreview({secrets:['secret'],emit:x=>output.push(x)});p.write(Buffer.from(frame({type:'response.output_item.added',item:{id:'a',type:'message',role:'assistant'}})));
 const delta=frame({type:'response.output_text.delta',item_id:'a',delta:'x'});p.write(Buffer.from(delta.repeat(10000)));const count=output.length;assert.ok(count<=2);p.close();await new Promise(r=>setTimeout(r,90));assert.equal(output.length,count+1);assert.equal(output.at(-1),'');
});
test('proxy streams only the safe UI preview while the CLI response remains buffered',async()=>{
 const http=require('node:http'),{startResponsesProxy}=require('../src/responses-proxy.cjs');let release,seenResolve;const observed=new Promise(r=>seenResolve=r);const gate=new Promise(r=>release=r);let server,proxy;
 try{
  server=http.createServer(async(req,res)=>{req.resume();res.writeHead(200,{'content-type':'text/event-stream'});res.write(frame({type:'response.output_item.added',item:{id:'a',type:'message',role:'assistant'}})+frame({type:'response.output_text.delta',item_id:'a',delta:'safe text'}));await gate;res.end(frame({type:'response.completed',response:{output:[]}}));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const events=[];proxy=await startResponsesProxy(`http://127.0.0.1:${server.address().port}/v1`,{responseSecrets:['synthetic-secret'],onPreview:e=>{events.push(e.text);if(e.text==='safe text')seenResolve();}});
  const response=fetch(proxy.baseUrl+'/responses',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({input:[]})});
  await Promise.race([observed,new Promise((_,reject)=>setTimeout(()=>reject(Error('preview timeout')),3000))]);assert.ok(events.includes('safe text'));release();const result=await response;assert.match(await result.text(),/safe text/);
 }finally{release?.();if(proxy)await proxy.close();if(server)await new Promise(r=>server.close(r));}
});
