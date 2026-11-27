'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {validateCapabilities,compileMcpServers}=require('../src/capabilities.cjs');
const {startReaBridge}=require('../src/rea-bridge.cjs');

const home=process.env.USERPROFILE||'';
const node=path.join(home,'.workbuddy','binaries','node','versions','24.22.1','node.exe');
const script=path.join(home,'.workbuddy','binaries','node','workspace','rea','node_modules','rea-agents','scripts','rea.mjs');

test('真实 Codex SDK 筛选 REA 工具并调用服务', {timeout:60000,skip:!fs.existsSync(node)||!fs.existsSync(script)},async()=>{
  const root=fs.mkdtempSync(path.join(process.cwd(),'.rea-sdk-'));
  let count=0, exposed=[],called=false;
  const fake=http.createServer(async(req,res)=>{
    let body=''; for await(const chunk of req)body+=chunk;
    const request=JSON.parse(body);count++;
    const namespace=(request.tools||[]).find(tool=>tool.name==='mcp__rea');
    if(namespace)exposed=namespace.tools.map(tool=>tool.name);
    const item=count===1?{type:'function_call',namespace:'mcp__rea',name:'binary_session',call_id:'rea_call',arguments:'{}'}:{type:'message',id:'m',role:'assistant',content:[{type:'output_text',text:'done'}]};
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const event of [{type:'response.created',response:{id:`r${count}`}},{type:'response.output_item.done',item},{type:'response.completed',response:{id:`r${count}`,usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}])res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));
  let bridge;
  try{
    const config=validateCapabilities({mcpServers:[{name:'rea',command:node,args:[script,'mcp'],enabled:true,enabledTools:['binary_session','analyze_javascript_application']}]});
    const servers=compileMcpServers(config);bridge=await startReaBridge({command:servers.rea.command,args:servers.rea.args,env:process.env});servers.rea={url:bridge.url,enabled_tools:servers.rea.enabled_tools,default_tools_approval_mode:'approve',required:true,startup_timeout_sec:30};
    const {Codex}=await import('@openai/codex-sdk');
    const client=new Codex({env:{...process.env,CODEX_HOME:root},config:{model_provider:'test_local',model_providers:{test_local:{name:'Test',base_url:`http://127.0.0.1:${fake.address().port}/v1`,wire_api:'responses',requires_openai_auth:false}},mcp_servers:servers}});
    const thread=client.startThread({model:'test',workingDirectory:root,skipGitRepoCheck:true,sandboxMode:'read-only',approvalPolicy:'never'});
    const {events}=await thread.runStreamed('检查 REA 会话',{signal:AbortSignal.timeout(45000)});
    for await(const event of events){if(event.type==='turn.failed')throw new Error(event.error.message);if(event.type==='item.completed'&&event.item.type==='mcp_tool_call'&&event.item.status==='completed'){called=true;assert.match(JSON.stringify(event.item.result),/rea-agents/);}if(event.type==='turn.completed')break;}
    assert.deepEqual(exposed.sort(),['analyze_javascript_application','binary_session']);
    assert.ok(called,'REA 工具未成功执行');
  }finally{
    await bridge?.close();
    await new Promise(resolve=>fake.close(resolve));
    await new Promise(resolve=>setTimeout(resolve,800));
    try{if(path.dirname(root)===process.cwd())fs.rmSync(root,{recursive:true,force:true});}catch{}
  }
});
