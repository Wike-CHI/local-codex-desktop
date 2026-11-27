'use strict';
// Isolated localhost probe: no real credentials, sessions or external services.
// UTF-8 JSON byte counts are not token counts and the synthetic MCP is not REA.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');

const root=fs.mkdtempSync(path.join(os.tmpdir(),'local-codex-context-probe-'));
// This synthetic secret exists only in this process. It exercises the env filter;
// its value is never forwarded to children, recorded, or included in output.
const sentinelName='CONTEXT_PROBE_VIRTUAL_SECRET_'+crypto.randomUUID().replace(/-/g,'');
const sentinelValue=crypto.randomUUID()+crypto.randomUUID();
process.env[sentinelName]=sentinelValue;
const fakeMcp=path.join(root,'mock-mcp.cjs');
fs.writeFileSync(fakeMcp,`'use strict';
const readline=require('node:readline');
if(Object.keys(process.env).some(k=>k.startsWith('CONTEXT_PROBE_VIRTUAL_SECRET_')))process.exit(2);
const tools=Array.from({length:10},(_,i)=>({name:'sample_tool_'+i,description:'Synthetic local tool for context-size measurement.',inputSchema:{type:'object',properties:{query:{type:'string',description:'Sample query text.'}},required:['query']}}));
readline.createInterface({input:process.stdin}).on('line',line=>{let r;try{r=JSON.parse(line)}catch{return}if(r.id===undefined)return;let result;if(r.method==='initialize')result={protocolVersion:r.params?.protocolVersion||'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'synthetic',version:'1'}};else if(r.method==='tools/list')result={tools};else return;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n')});`);

const allowed=new Set(['PATH','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS']);
const env={};for(const k of Object.keys(process.env)){if(!allowed.has(k.toUpperCase()))continue;const v=process.env[k];if(typeof v==='string')env[k]=v;}
if(Object.hasOwn(env,sentinelName))throw Error('synthetic secret was not filtered');
env.USERPROFILE=root;env.HOMEDRIVE=path.parse(root).root.slice(0,2);env.HOMEPATH=root.slice(2);env.CODEX_HOME=path.join(root,'codex');
fs.mkdirSync(env.CODEX_HOME);
const counts=[];let current;
const bytes=x=>Buffer.byteLength(JSON.stringify(x??null),'utf8');
const server=http.createServer(async(req,res)=>{try{
 let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>8*1024*1024)throw Error('request too large');}
 if(body.includes(sentinelValue)||body.includes(sentinelName))throw Error('synthetic secret leaked');
 const data=JSON.parse(body),tools=Array.isArray(data.tools)?data.tools:[];
 current.requests.push({instructions_bytes:bytes(data.instructions),input_bytes:bytes(data.input),tools_bytes:bytes(tools),tool_count:tools.reduce((n,t)=>n+(Array.isArray(t.tools)?t.tools.length:1),0)});
 const events=[{type:'response.created',response:{id:'response_probe'}},{type:'response.output_item.done',item:{type:'message',role:'assistant',id:'message_probe',content:[{type:'output_text',text:'ok'}]}},{type:'response.completed',response:{id:'response_probe',usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}];
 res.writeHead(200,{'content-type':'text/event-stream'});for(const e of events)res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);res.end();
 }catch{res.writeHead(400);res.end();}});

(async()=>{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 try{const {Codex}=await import('@openai/codex-sdk');for(const scenario of ['base','cli','synthetic_mcp']){
  current={scenario,requests:[]};counts.push(current);
  const cli=scenario==='cli';const mcp=scenario==='synthetic_mcp';
  const config={skills:{include_instructions:false},features:{shell_tool:cli,unified_exec:cli,multi_agent:false,skip_host_skill_discovery:true,skill_search:false},model_provider:'probe',model_providers:{probe:{name:'Local probe',base_url:`http://127.0.0.1:${server.address().port}/v1`,wire_api:'responses',requires_openai_auth:false}},mcp_servers:mcp?{sample:{command:process.execPath,args:[fakeMcp],required:true,startup_timeout_sec:15}}:{}};
  const override=require('../src/codex-runtime.cjs').compatibleCodexPath();const client=new Codex({env,config,...(override?{codexPathOverride:override}:{})});const thread=client.startThread({model:'probe',workingDirectory:root,skipGitRepoCheck:true,sandboxMode:'read-only',approvalPolicy:'never'});
  const {events}=await thread.runStreamed('Reply OK.',{signal:AbortSignal.timeout(35000)});let completed=false;for await(const event of events){if(event.type==='turn.failed')throw Error('probe turn failed');if(event.type==='turn.completed'){completed=true;break;}}
  if(!completed||current.requests.length===0)throw Error('probe did not complete');
 }
 console.log(JSON.stringify({notice:'UTF-8 JSON bytes are not tokens; the MCP schema is synthetic, not the user configuration.',scenarios:counts},null,2));
 }finally{delete process.env[sentinelName];server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error('Context probe failed during '+(current?.scenario||'setup')+' ('+String(error?.code||error?.name||'error')+'); no request body or credentials were logged.');process.exitCode=1;});
