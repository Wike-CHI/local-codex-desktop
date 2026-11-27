'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {compatibleCodexPath}=require('../src/codex-runtime.cjs');
const {threadOptions}=require('../src/thread-options.cjs');
const {turnOptions}=require('../src/sdk-settings.cjs');

test('real SDK and compatible CLI pass structured output and thread options to Responses', {timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.sdk-options-e2e-'));
 const workspace=path.join(root,'workspace'),home=path.join(root,'home'),extra=path.join(root,'extra');
 for(const dir of [workspace,home,extra])fs.mkdirSync(dir);
 const requests=[];
 const server=http.createServer(async(req,res)=>{try{let raw='';for await(const chunk of req)raw+=chunk;requests.push(JSON.parse(raw));
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const event of [{type:'response.created',response:{id:'r'}},{type:'response.output_item.done',item:{type:'message',role:'assistant',id:'m',content:[{type:'output_text',text:'{"answer":"ok"}'}]}},{type:'response.completed',response:{id:'r',usage:{input_tokens:1,output_tokens:2,total_tokens:3}}}])res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();}catch{res.writeHead(500).end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{
  const {Codex}=await import('@openai/codex-sdk');const runtime=compatibleCodexPath();assert.ok(runtime,'validated compatibility CLI is required for this test');
  const client=new Codex({codexPathOverride:runtime,env:{...process.env,CODEX_HOME:home},config:{features:{shell_tool:false,unified_exec:false},model_provider:'mock',model_providers:{mock:{name:'mock',base_url:`http://127.0.0.1:${server.address().port}/v1`,wire_api:'responses',requires_openai_auth:false}}}});
  const schema={type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false};
  const settings={model:'test',workspace,sandbox:'danger-full-access',additionalDirectories:[extra],skipGitRepoCheck:true,threadSource:'desktop-test',modelReasoningEffort:'high',webSearchMode:'cached',outputSchema:schema};
  const thread=client.startThread(threadOptions(settings));const stream=await thread.runStreamed('Respond with JSON.',turnOptions(settings,AbortSignal.timeout(45000)));let answer='',complete=false;
  for await(const event of stream.events){if(event.type==='item.completed'&&event.item.type==='agent_message')answer+=event.item.text;if(event.type==='turn.completed')complete=true;if(event.type==='turn.failed'||event.type==='error')throw Error(event.error?.message||event.message);}
  assert.equal(complete,true);assert.deepEqual(JSON.parse(answer),{answer:'ok'});assert.equal(requests.length,1);
  const request=requests[0];assert.deepEqual(request.text?.format?.schema,schema,'structured schema must reach model request');
  assert.equal(request.reasoning?.effort,settings.modelReasoningEffort);
  assert.ok(request.tools?.some(tool=>tool.type==='web_search'), 'cached web search should be offered to the model');
 } finally {await new Promise(r=>server.close(r));try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});
