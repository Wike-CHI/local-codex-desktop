'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {startReaBridge,validReaLaunch}=require('../src/rea-bridge.cjs');
const command=process.env.REA_TEST_WINDOWS_NODE||process.execPath;
const script=process.env.REA_TEST_WINDOWS_SCRIPT;
test('拒绝不符合 REA 固定启动方式的命令',async()=>{await assert.rejects(startReaBridge({command:process.execPath,args:['-e','bad'],env:{}}),/配置无效/);});
test('REA 工具调用在 MAX 拒绝时不转发', {timeout:15000,skip:!fs.existsSync(command)},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rea-preflight-')),dir=path.join(root,'rea-agents','scripts');fs.mkdirSync(dir,{recursive:true});const mock=path.join(dir,'rea.mjs'),marker=path.join(root,'called');
 fs.writeFileSync(mock,`import readline from 'node:readline';import fs from 'node:fs';readline.createInterface({input:process.stdin}).on('line',s=>{const m=JSON.parse(s);if(m.id===undefined)return;let result;if(m.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}};else if(m.method==='tools/call'){fs.writeFileSync(${JSON.stringify(marker)},'called');result={content:[{type:'text',text:'ok'}]}}else if(m.method==='tools/list')result={tools:[]};else return;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`);
 let allow=false;const names=[];const bridge=await startReaBridge({command,args:[mock,'mcp'],env:process.env,beforeTool:async name=>{names.push(name);if(!allow)throw Error('租约已失效');}});try{const post=()=>fetch(bridge.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'inspect_artifact',arguments:{}}})});const denied=await post();assert.equal(denied.status,500);assert.match(await denied.text(),/租约已失效/);assert.equal(fs.existsSync(marker),false);allow=true;assert.equal((await post()).status,200);assert.equal(fs.existsSync(marker),true);assert.deepEqual(names,['rea.inspect_artifact','rea.inspect_artifact']);}finally{await bridge.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('Kali REA 仅允许固定 WSL、发行版、用户和非 shell 启动参数',()=>{
  const systemRoot=process.env.SystemRoot||process.env.SYSTEMROOT;
  if(!systemRoot)return;
  const wsl=path.join(systemRoot,'System32','wsl.exe');
  const args=['-d','kali-linux','-u','testuser','--exec','/home/testuser/.local/node/bin/node','/home/testuser/.local/rea/node_modules/rea-agents/scripts/rea.mjs','mcp'];
  assert.equal(validReaLaunch(wsl,args),true);
  for(const bad of [
    [...args.slice(0,3),'root',...args.slice(4)],
    [...args.slice(0,1),'Ubuntu',...args.slice(2)],
    [...args.slice(0,4),'sh',...args.slice(5)],
    [...args.slice(0,5),'/bin/sh',...args.slice(6)],
    [...args.slice(0,6),'/tmp/../home/testuser/rea-agents/scripts/rea.mjs','mcp'],
    [...args,'--extra'],
  ])assert.equal(validReaLaunch(wsl,bad),false);
  assert.equal(validReaLaunch(path.join(systemRoot,'Temp','wsl.exe'),args),false);
});
test('真实 REA 桥接支持认证路径、并发请求和明确关闭', {timeout:45000,skip:!fs.existsSync(command)||!fs.existsSync(script)},async()=>{
  const env={};for(const key of ['PATH','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA'])if(process.env[key])env[key]=process.env[key];
  const fixture=path.join(os.tmpdir(),`rea-fixture-${require('node:crypto').randomUUID()}.js`);fs.writeFileSync(fixture,'const example = 1;');
  const bridge=await startReaBridge({command,args:[script,'mcp'],env});
  try{
    assert.equal(bridge.healthy,true);
    assert.equal(new URL(bridge.url).hostname,'127.0.0.1');
    assert.equal((await fetch(new URL('/wrong',bridge.url))).status,404);
    async function call(id,method,params={}){const res=await fetch(bridge.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});assert.equal(res.status,200);return res.json();}
    const [init,tools,session]=await Promise.all([call(41,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}}),call(42,'tools/list'),call(43,'tools/call',{name:'binary_session',arguments:{}})]);
    assert.equal(init.id,41);assert.ok(init.result.serverInfo);
    assert.equal(tools.id,42);assert.ok(tools.result.tools.some(x=>x.name==='binary_session'));
    assert.equal(session.id,43);assert.ok(!session.result.isError);
    const opened=await call(44,'tools/call',{name:'open_binary',arguments:{path:fixture}});assert.ok(!opened.result.isError);
    const second=await call(45,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test-again',version:'1'}});assert.deepEqual(second.result,init.result);
    const resumed=await call(46,'tools/call',{name:'binary_session',arguments:{}});assert.match(JSON.stringify(resumed.result),/\\"open\\":true/);
    const closed=await call(47,'tools/call',{name:'close_binary',arguments:{}});assert.ok(!closed.result.isError);
  }finally{await bridge.close();fs.unlinkSync(fixture);}
  assert.equal(bridge.healthy,false);
  await assert.rejects(fetch(bridge.url));
});
test('取消通知将客户端 ID 映射为 REA 请求 ID', {timeout:15000,skip:!fs.existsSync(command)},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rea-cancel-'));
  const dir=path.join(root,'rea-agents','scripts');fs.mkdirSync(dir,{recursive:true});const mock=path.join(dir,'rea.mjs');
  fs.writeFileSync(mock,`import readline from 'node:readline';let active,count=0;const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');readline.createInterface({input:process.stdin}).on('line',s=>{const m=JSON.parse(s);if(m.method==='initialize')send({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}}});else if(m.method==='slow')active=m.id;else if(m.method==='status')send({jsonrpc:'2.0',id:m.id,result:{ready:active!==undefined,count}});else if(m.method==='exit')process.exit(2);else if(m.method==='notifications/cancelled'&&active===m.params.requestId){count++;send({jsonrpc:'2.0',id:active,result:{cancelled:true}});active=undefined;}});`);
  const bridge=await startReaBridge({command,args:[mock,'mcp'],env:process.env});
  const post=body=>fetch(bridge.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  try{
    const slow=post({jsonrpc:'2.0',id:'client-123',method:'slow'});
    let ready=false;for(let i=0;i<30&&!ready;i++){const r=await post({jsonrpc:'2.0',id:`status-${i}`,method:'status'});ready=(await r.json()).result.ready;if(!ready)await new Promise(r=>setTimeout(r,20));}assert.ok(ready);
    assert.equal((await post({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'client-123'}})).status,202);
    const result=await (await slow).json();assert.equal(result.id,'client-123');assert.equal(result.result.cancelled,true);
    const controller=new AbortController();const disconnected=fetch(bridge.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:'disconnected',method:'slow'}),signal:controller.signal});disconnected.catch(()=>{});
    ready=false;for(let i=0;i<30&&!ready;i++){const r=await post({jsonrpc:'2.0',id:`wait-${i}`,method:'status'});ready=(await r.json()).result.ready;if(!ready)await new Promise(r=>setTimeout(r,20));}assert.ok(ready);controller.abort();await assert.rejects(disconnected);
    let count=0;for(let i=0;i<30&&count<2;i++){const r=await post({jsonrpc:'2.0',id:`count-${i}`,method:'status'});count=(await r.json()).result.count;if(count<2)await new Promise(r=>setTimeout(r,20));}assert.equal(count,2,'断开连接未取消 REA 请求');
    assert.equal((await post({jsonrpc:'2.0',id:'exit',method:'exit'})).status,500);assert.equal(bridge.healthy,false);
  }finally{await bridge.close();fs.rmSync(root,{recursive:true,force:true});}
});
