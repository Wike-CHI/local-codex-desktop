'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),{execFileSync}=require('node:child_process');
const {threadOptions}=require('../src/thread-options.cjs');const {compatibleCodexPath}=require('../src/codex-runtime.cjs');
test('verified CLI receives workspace network option and completes a local mock model turn', {timeout:60000},async t=>{
 const binary=compatibleCodexPath();if(!binary){t.skip('verified Windows compatibility CLI unavailable');return;}
 const root=fs.mkdtempSync(path.join(process.cwd(),'.sdk-workspace-network-')),workspace=path.join(root,'workspace'),home=path.join(root,'home');fs.mkdirSync(workspace);fs.mkdirSync(home);
 let observed=false,requests=0;
 const model=http.createServer(async(req,res)=>{for await(const _ of req){}requests++;
  const ps=`Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${process.pid} -and $_.Name -eq 'codex.exe' } | ForEach-Object { $_.CommandLine }`;
  const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  try{const line=execFileSync(exe,['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',timeout:10000,windowsHide:true});observed ||= line.includes('sandbox_workspace_write.network_access=true');}catch{}
  const events=[{type:'response.created',response:{id:`r${requests}`}},{type:'response.output_item.done',item:{type:'message',role:'assistant',id:'m',content:[{type:'output_text',text:'NETWORK_OPTION_ACCEPTED'}]}},{type:'response.completed',response:{id:`r${requests}`,usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}];res.writeHead(200,{'content-type':'text/event-stream'});for(const e of events)res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);res.end();});
 await new Promise(r=>model.listen(0,'127.0.0.1',r));
 try{const {Codex}=await import('@openai/codex-sdk');const client=new Codex({codexPathOverride:binary,env:{...process.env,CODEX_HOME:home},config:{skills:{include_instructions:false},features:{skip_host_skill_discovery:true,skill_search:false,shell_tool:false,unified_exec:false},model_provider:'test_local',model_providers:{test_local:{name:'Test',base_url:`http://127.0.0.1:${model.address().port}/v1`,wire_api:'responses',requires_openai_auth:false}}}});
  const opts=threadOptions({model:'test',workspace,sandbox:'workspace-write',workspaceNetworkAccess:true});assert.equal(opts.networkAccessEnabled,true);
  const {events}=await client.startThread(opts).runStreamed('Reply with the marker.',{signal:AbortSignal.timeout(45000)});let answer='',done=false;
  for await(const e of events){if(e.type==='turn.failed')throw Error(e.error.message);if(e.type==='item.completed'&&e.item.type==='agent_message')answer+=e.item.text||'';if(e.type==='turn.completed')done=true;}
  assert.ok(observed,'compatible CLI command line must include sandbox_workspace_write.network_access=true');assert.equal(answer,'NETWORK_OPTION_ACCEPTED');assert.ok(done);assert.ok(requests>0);
 }finally{await new Promise(r=>model.close(r));await new Promise(r=>setTimeout(r,800));try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});
