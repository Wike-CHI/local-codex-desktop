'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {spawnSync,execFileSync}=require('node:child_process');
const {startReaBridge}=require('../src/rea-bridge.cjs');

const wsl=path.join(process.env.SystemRoot||process.env.SYSTEMROOT||'C:\\Windows','System32','wsl.exe');
// This optional integration test runs only with an explicitly configured fixture.
const node=process.env.REA_TEST_WSL_NODE;
const script=process.env.REA_TEST_WSL_SCRIPT;
const user=process.env.REA_TEST_WSL_USER;
const wslArgs=['-d',process.env.REA_TEST_WSL_DISTRO||'kali-linux','-u',user,'--exec'];
const available=Boolean(node&&script&&user)&&process.platform==='win32'&&fs.existsSync(wsl)&&spawnSync(wsl,[...wslArgs,'test','-x',node],{windowsHide:true,timeout:10000}).status===0&&spawnSync(wsl,[...wslArgs,'test','-r',script],{windowsHide:true,timeout:10000}).status===0;

test('Codex SDK 通过 Kali REA 筛选并分析 EVM 字节码',{timeout:60000,skip:!available},async()=>{
  const root=fs.mkdtempSync(path.join(process.cwd(),'.kali-rea-sdk-'));
  const fixture=path.join(root,'evm-fixture.hex');fs.writeFileSync(fixture,'0x60006000f3');
  let bridge,called=false,exposed=[],count=0;
  const linuxFixture=execFileSync(wsl,[...wslArgs,'wslpath','-a',fixture],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
  const fake=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    const request=JSON.parse(body);count++;
    const namespace=(request.tools||[]).find(tool=>tool.name==='mcp__rea_kali');
    if(namespace)exposed=namespace.tools.map(tool=>tool.name);
    const item=count===1?{type:'function_call',namespace:'mcp__rea_kali',name:'inspect_evm_interface',call_id:'evm_call',arguments:JSON.stringify({path:linuxFixture,encoding:'hex',detail:'summary'})}:{type:'message',id:'m',role:'assistant',content:[{type:'output_text',text:'done'}]};
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const event of [{type:'response.created',response:{id:`r${count}`}},{type:'response.output_item.done',item},{type:'response.completed',response:{id:`r${count}`,usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}])res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));
  try{
    bridge=await startReaBridge({command:wsl,args:[...wslArgs,node,script,'mcp'],env:process.env});
    const {Codex}=await import('@openai/codex-sdk');
    const client=new Codex({env:{...process.env,CODEX_HOME:root},config:{model_provider:'test_local',model_providers:{test_local:{name:'Test',base_url:`http://127.0.0.1:${fake.address().port}/v1`,wire_api:'responses',requires_openai_auth:false}},mcp_servers:{rea_kali:{url:bridge.url,enabled_tools:['inspect_evm_interface','inspect_analysis_view'],default_tools_approval_mode:'approve',required:true,startup_timeout_sec:30}}}});
    const thread=client.startThread({model:'test',workingDirectory:root,skipGitRepoCheck:true,sandboxMode:'read-only',approvalPolicy:'never'});
    const {events}=await thread.runStreamed('分析测试字节码',{signal:AbortSignal.timeout(45000)});
    for await(const event of events){if(event.type==='turn.failed')throw new Error(event.error.message);if(event.type==='item.completed'&&event.item.type==='mcp_tool_call'&&event.item.status==='completed'){called=true;assert.equal(event.item.result.structured_content?.normalized_result?.parent_operation,'inspect_evm_interface');}if(event.type==='turn.completed')break;}
    assert.deepEqual(exposed.sort(),['inspect_analysis_view','inspect_evm_interface']);
    assert.ok(called,'Kali REA EVM 工具未成功执行');
  }finally{
    await bridge?.close();await new Promise(resolve=>fake.close(resolve));await new Promise(resolve=>setTimeout(resolve,800));
    try{if(path.dirname(root)===process.cwd())fs.rmSync(root,{recursive:true,force:true});}catch{}
  }
});
