'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {Readable}=require('node:stream');const {secretResponseFilter}=require('../src/responses-secret-filter.cjs');
const frame=e=>`data: ${JSON.stringify(e)}\n\n`;
async function filter(input,secret='synthetic-secret'){const seen=[],out=[];const stream=Readable.from([input.slice(0,17),input.slice(17)]).pipe(secretResponseFilter([secret],e=>seen.push(e)));for await(const c of stream)out.push(c);return {text:Buffer.concat(out).toString(),seen};}
test('rejects split deltas, escaped values and secrets across completed message items',async()=>{
 for(const input of [frame({type:'response.output_text.delta',item_id:'1',delta:'synthetic-'})+frame({type:'response.output_text.delta',item_id:'1',delta:'secret'}),frame({type:'response.output_item.done',item:{type:'message',content:[{text:'synthetic-'}]}})+frame({type:'response.output_item.done',item:{type:'message',content:[{text:'secret'}]}}),frame({type:'response.output_item.done',item:{arguments:'synthetic-secret'}})]){const result=await filter(input);assert.match(result.text,/受保护/);assert.ok(!result.text.includes('synthetic-secret'));assert.equal(result.seen.length,0);}
});
test('passes safe tool arguments unchanged, rejects malformed data and bounds response',async()=>{
 const input=frame({type:'response.output_item.done',item:{type:'function_call',arguments:'{"x":1}'}});const result=await filter(input);assert.equal(result.text,input);assert.equal(result.seen.length,1);assert.match((await filter('data: invalid\n\n')).text,/受保护/);await assert.rejects(()=>filter('x'.repeat(17*1024*1024)),/上限/);
});
test('handles CR-only and mixed split delimiters without leaking a secret',async()=>{
 const first=JSON.stringify({type:'response.output_text.delta',item_id:'1',delta:'synthetic-'}),second=JSON.stringify({type:'response.output_text.delta',item_id:'1',delta:'secret'});
 for(const input of [`data: ${first}\r\rdata: ${second}\r\r`,`data: ${first}\r\ndata: ${second}\r\n\r\n`]){const result=await filter(input);assert.match(result.text,/已停止处理/);assert.ok(!result.text.includes('synthetic-'));assert.equal(result.seen.length,0);}
 const safe=`data: ${JSON.stringify({type:'response.output_text.delta',delta:'你好'})}\r\r`;assert.equal((await filter(safe)).text,safe);
});
test('checks all message snapshot phases without concatenating repeated snapshots',async()=>{
 const item={id:'m',type:'message',content:[{type:'output_text',text:'synthetic-'},{type:'output_text',text:'secret'}]};
 const inputs=[frame({type:'response.output_item.added',item}),frame({type:'response.output_item.done',item}),frame({type:'response.completed',response:{output:[item]}}),frame({type:'response.content_part.added',item_id:'m',content_index:0,part:{text:'synthetic-'}})+frame({type:'response.content_part.added',item_id:'m',content_index:1,part:{text:'secret'}})];
 for(const input of inputs){const result=await filter(input);assert.match(result.text,/已停止处理/);assert.equal(result.seen.length,0);}
 const repeated=frame({type:'response.output_item.added',item:{id:'m',type:'message',content:[{text:'synthetic-'}]}})+frame({type:'response.output_item.done',item:{id:'m',type:'message',content:[{text:'secret'}]}});
 assert.equal((await filter(repeated)).text,repeated);
});
test('rejects duplicate snapshot identities before previous fragments can be overwritten',async()=>{
 const secretItem={id:'m',type:'message',content:[{text:'synthetic-'},{text:'secret'}]},safeItem={id:'m',type:'message',content:[{text:'safe'}]};
 const inputs=[
  frame({type:'response.output_item.added',item:secretItem})+frame({type:'response.output_item.added',item:safeItem}),
  frame({type:'response.output_item.done',item:secretItem})+frame({type:'response.output_item.done',item:safeItem}),
  frame({type:'response.content_part.added',item_id:'m',content_index:0,part:{text:'synthetic-'}})+frame({type:'response.content_part.added',item_id:'m',content_index:1,part:{text:'secret'}})+frame({type:'response.content_part.added',item_id:'m',content_index:0,part:{text:'safe'}}),
  frame({type:'response.content_part.done',item_id:'m',content_index:0,part:{text:'synthetic-'}})+frame({type:'response.content_part.done',item_id:'m',content_index:1,part:{text:'secret'}})+frame({type:'response.content_part.done',item_id:'m',content_index:1,part:{text:'safe'}}),
  frame({type:'response.completed',response:{output:[secretItem]}})+frame({type:'response.completed',response:{output:[safeItem]}}),
  frame({type:'response.incomplete',response:{output:[secretItem]}})+frame({type:'response.completed',response:{output:[safeItem]}}),
  frame({type:'response.completed',response:{output:[secretItem,safeItem]}})
 ];
 for(const input of inputs){const result=await filter(input);assert.match(result.text,/已停止处理/);assert.equal(result.seen.length,0);}
 const normal=frame({type:'response.output_item.added',item:safeItem})+frame({type:'response.output_item.done',item:safeItem})+frame({type:'response.completed',response:{output:[safeItem]}});assert.equal((await filter(normal)).text,normal);
});
test('bounded incremental input is linear and cancellation emits nothing',async()=>{
 const n=200000,stream=Readable.from((function*(){for(let i=0;i<n;i++)yield Buffer.from(':');})()).pipe(secretResponseFilter(['secret'],()=>{}));let invalid='';for await(const part of stream)invalid+=part;assert.match(invalid,/已停止处理/);
 const source=new Readable({read(){}}),protectedStream=source.pipe(secretResponseFilter(['secret'],()=>{}));let output='';protectedStream.on('data',c=>output+=c);source.push('data: {"delta":"synthetic-"}');protectedStream.destroy();source.destroy();await new Promise(r=>setImmediate(r));assert.equal(output,'');
});
