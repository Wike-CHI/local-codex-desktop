'use strict';
const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
async function waitFor(predicate,ms=30000){const end=Date.now()+ms;while(Date.now()<end){if(await predicate())return;await new Promise(r=>setTimeout(r,50));}throw Error('等待超时');}
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'codex-real-restart-')),data=path.join(root,'data'),workspace=path.join(root,'project');fs.mkdirSync(data);fs.mkdirSync(workspace);
 let calls=0;const open=new Set();const server=http.createServer(async(req,res)=>{
  if(req.url==='/v1/models'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{id:'mock'}]}));return;}
  if(req.url==='/v1/chat/completions'){for await(const _ of req){}calls++;if(calls===1||calls===3){open.add(res);res.on('close',()=>open.delete(res));return;}res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta:{content:'RESUMED_OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;}
  res.writeHead(404).end();
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'mock',workspace,workspaceExplicit:true,mode:'local',sandbox:'read-only'}));
 const exe=require('../src/runtime-paths.cjs').electronPath();let app;
 try{
  app=await electron.launch({executablePath:exe,args:['.',`--user-data-dir=${data}`]});let page=await app.firstWindow();const session=await page.evaluate(()=>window.localAI.createSession());
  await page.evaluate(id=>window.localAI.sendMessage({sessionId:id,text:'恢复测试',mode:'local',attachments:[]}),session.id);await waitFor(()=>calls===1);
  const mainPid=await app.evaluate(()=>process.pid);assert.ok(Number.isInteger(mainPid)&&mainPid>0);process.kill(mainPid,'SIGKILL');await waitFor(()=>{try{process.kill(mainPid,0);return false;}catch{return true;}},10000);await app.close().catch(()=>{});app=null;console.log('PASS: killed actual desktop process during an unfinished model request');
  app=await electron.launch({executablePath:exe,args:['.',`--user-data-dir=${data}`]});page=await app.firstWindow();await waitFor(async()=>{const s=await page.evaluate(id=>window.localAI.getSession(id),session.id);return s?.messages?.some(m=>m.role==='assistant'&&m.content==='RESUMED_OK');},30000);
  const restored=await page.evaluate(id=>window.localAI.getSession(id),session.id);assert.equal(restored.messages.filter(m=>m.role==='user').length,1);assert.equal(restored.messages.at(-1).content,'RESUMED_OK');assert.equal(calls,2);console.log('PASS: restarted desktop resumed the interrupted tool-free chat without duplicating the user message');
  const stopped=await page.evaluate(()=>window.localAI.createSession());await page.evaluate(id=>window.localAI.sendMessage({sessionId:id,text:'取消测试',mode:'local',attachments:[]}),stopped.id);await waitFor(()=>calls===3);
  const quittingPid=await app.evaluate(()=>process.pid);await app.evaluate(({app})=>app.quit()).catch(()=>{});await waitFor(()=>{try{process.kill(quittingPid,0);return false;}catch{return true;}},10000);await app.close().catch(()=>{});app=null;
  app=await electron.launch({executablePath:exe,args:['.',`--user-data-dir=${data}`]});page=await app.firstWindow();await page.evaluate(id=>window.localAI.getSession(id),stopped.id);await new Promise(r=>setTimeout(r,500));assert.equal(calls,3,'user-cancelled chat must not resume');
  const {CheckpointStore}=require('../src/checkpoint-store.cjs');const db=new CheckpointStore(data);try{assert.equal(db.load(stopped.id).checkpoint.phase,'cancelled');}finally{db.close();}console.log('PASS: explicit app exit preserved cancellation and did not restart the chat');
  await app.close();app=null;console.log('PASS: real desktop crash/restart integration');
 }finally{if(app)await app.close().catch(()=>{});for(const res of open)res.destroy();await new Promise(r=>server.close(r));try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
})().catch(e=>{console.error(e);process.exitCode=1;});
