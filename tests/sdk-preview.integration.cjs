'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {startResponsesProxy}=require('../src/responses-proxy.cjs');
const {compatibleCodexPath}=require('../src/codex-runtime.cjs');
test('real SDK receives the completed message while upstream chunks are previewed', {timeout:45000},async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.sdk-preview-'));const seen=[];let completed=false;
 const model=http.createServer(async(req,res)=>{for await(const _ of req){};res.writeHead(200,{'content-type':'text/event-stream'});const emit=e=>res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  emit({type:'response.created',response:{id:'r'}});
  emit({type:'response.output_item.added',output_index:0,item:{id:'m',type:'message',role:'assistant',content:[],status:'in_progress'}});
  emit({type:'response.content_part.added',item_id:'m',output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
  emit({type:'response.output_text.delta',item_id:'m',output_index:0,content_index:0,delta:'Hello '});
  await new Promise(r=>setTimeout(r,250));
  emit({type:'response.output_text.delta',item_id:'m',output_index:0,content_index:0,delta:'world'});
  emit({type:'response.output_item.done',output_index:0,item:{id:'m',type:'message',role:'assistant',content:[{type:'output_text',text:'Hello world'}]}});
  emit({type:'response.completed',response:{id:'r',usage:{input_tokens:1,output_tokens:2,total_tokens:3}}});res.end();
 });await new Promise(r=>model.listen(0,'127.0.0.1',r));
 const proxy=await startResponsesProxy(`http://127.0.0.1:${model.address().port}/v1`,{onPreview:e=>seen.push({...e,beforeCompleted:!completed})});
 try{const {Codex}=await import('@openai/codex-sdk');const client=new Codex({codexPathOverride:compatibleCodexPath()||undefined,env:{...process.env,CODEX_HOME:root},config:{features:{shell_tool:false,unified_exec:false},model_provider:'mock',model_providers:{mock:{name:'mock',base_url:proxy.baseUrl,wire_api:'responses',requires_openai_auth:false}}}});
  const thread=client.startThread({model:'test',workingDirectory:root,skipGitRepoCheck:true,sandboxMode:'read-only',approvalPolicy:'never'});const result=await thread.runStreamed('reply',{signal:AbortSignal.timeout(30000)});let answer='';
  for await(const e of result.events){if(e.type==='item.completed'&&e.item.type==='agent_message'){completed=true;answer+=e.item.text;}if(e.type==='turn.failed')throw Error(e.error.message);}
  assert.equal(answer,'Hello world');assert.ok(seen.some(e=>e.text==='Hello '&&e.beforeCompleted));assert.ok(seen.some(e=>e.text==='Hello world'&&e.beforeCompleted));assert.ok(seen.some(e=>e.text===''));
 }finally{await proxy.close();await new Promise(r=>model.close(r));try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});
