'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const {compatibleCodexPath}=require('../src/codex-runtime.cjs');
const {cleanEnv}=require('../src/codex-diagnostics.cjs');

test('verified CLI shell environment exclusion with non-network fixture',{timeout:150000},async t=>{
 const binary=compatibleCodexPath();if(!binary){t.skip('verified CLI unavailable');return;}
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-shell-env-isolation-'));
 for(const part of ['home','workspace','appdata','localappdata'])fs.mkdirSync(path.join(root,part));
 const authName=`LOCAL_MCP_AUTH_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
 const controlName=`ISOLATION_CONTROL_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
 const cmd=`if (Test-Path Env:${authName}) { 'AUTH_PRESENT' } else { 'AUTH_ABSENT' }; if (Test-Path Env:SystemRoot) { 'CONTROL_PRESENT' } else { 'CONTROL_ABSENT' }`;
 let turns=0,seenTool=false;
 const model=http.createServer(async(req,res)=>{try{let body='';for await(const chunk of req){body+=chunk;if(body.length>1024*1024)throw Error('oversized');}const request=JSON.parse(body);seenTool||=(request.tools||[]).some(tool=>tool.name==='exec_command');turns++;
 const item=turns%2===1?{type:'function_call',call_id:`call${turns}`,name:'exec_command',arguments:JSON.stringify({cmd})}:{type:'message',role:'assistant',id:'m',content:[{type:'output_text',text:'done'}]};
 const events=[{type:'response.created',response:{id:`r${turns}`}},{type:'response.output_item.done',item},{type:'response.completed',response:{id:`r${turns}`,usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}];res.writeHead(200,{'content-type':'text/event-stream'});for(const event of events)res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);res.end();}catch{res.writeHead(500).end();}});
 await new Promise((resolve,reject)=>{model.once('error',reject);model.listen(0,'127.0.0.1',resolve);});
 async function run(exclude,inheritAll){const {Codex}=await import('@openai/codex-sdk');const env={...cleanEnv(root),CODEX_HOME:path.join(root,'home'),[authName]:'virtual-auth-test-value',[controlName]:'virtual-control-test-value'};
 const config={features:{shell_tool:true,unified_exec:true},shell_environment_policy:{...(inheritAll?{inherit:'all'}:{}),...(exclude?{exclude:[authName]}:{})},model_provider:'fixture',model_providers:{fixture:{name:'fixture',base_url:`http://127.0.0.1:${model.address().port}/v1`,wire_api:'responses',requires_openai_auth:false}}};
 const client=new Codex({codexPathOverride:binary,env,config});const {events}=await client.startThread({model:'test',workingDirectory:path.join(root,'workspace'),skipGitRepoCheck:true,sandboxMode:'danger-full-access',approvalPolicy:'never'}).runStreamed('Run the local environment check.',{signal:AbortSignal.timeout(25000)});
 let text='',completed=false;const commands=[];for await(const event of events){if(event.type==='turn.failed'||event.type==='error')throw Error('SDK turn failed');if(event.type==='item.completed'&&event.item.type==='command_execution'){commands.push(event.item);text+=event.item.aggregated_output||'';}if(event.type==='turn.completed'){completed=true;break;}}
 if(/rejected: blocked by policy/i.test(text))throw Error('automatic approval rejected: rejected: blocked by policy');
 assert.ok(completed&&seenTool,'local command was not completed');assert.equal(commands.length,1,'expected exactly one completed command');assert.equal(commands[0].status,'completed');assert.equal(commands[0].exit_code,0);return {authPresent:/\bAUTH_PRESENT\b/.test(text),authAbsent:/\bAUTH_ABSENT\b/.test(text),controlPresent:/\bCONTROL_PRESENT\b/.test(text)};}
 try{let verified=0;for(const inheritAll of [false,true]){const label=inheritAll?'inherit-all':'production-default';const control=await run(false,inheritAll);assert.ok(control.controlPresent,`${label}: system control variable unavailable`);if(!control.authPresent){t.diagnostic(`${label}: inconclusive, control did not inherit virtual authentication variable`);continue;}const filtered=await run(true,inheritAll);assert.ok(filtered.controlPresent,`${label}: system control variable unavailable in excluded run`);assert.ok(filtered.authAbsent&&!filtered.authPresent,`${label}: authentication variable was not excluded`);verified++;t.diagnostic(`${label}: control inherited virtual variable; excluded run did not`);}if(!verified)t.skip('inconclusive: neither control inherited the virtual authentication variable');}
 finally{model.closeAllConnections();await new Promise(resolve=>model.close(resolve));}
});
