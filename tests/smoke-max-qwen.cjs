'use strict';
const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.max-qwen-smoke-'));
 const data=path.join(root,'profile'),base=path.join(root,'workspace-parent');fs.mkdirSync(data);fs.mkdirSync(base);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({workspace:base,workspaceExplicit:true,baseUrl:'http://127.0.0.1:1235/v1',model:'qwen3.5-9b-the-defiant-fable-uncensored-heretic-neo-imatrix-max-mtp',mode:'codex',sandbox:'read-only'}));
 let app;const began=Date.now();
 try{
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${data}`]});
  await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},base);
  const page=await app.firstWindow();page.setDefaultTimeout(20000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.click('#task-create-open');await page.fill('#task-goal','请只回复 MAX_LIVE_TEST_OK');await page.fill('#task-rules','worker_ok');await page.click('#task-directory-choose');await page.click('#task-submit');
  await page.waitForFunction(()=>!document.querySelector('#task-dialog').open);const tasks=await page.evaluate(()=>window.localAI.listTasks());assert.equal(tasks.length,1);const task=tasks[0];
  await page.fill('#prompt','请只回复 MAX_LIVE_TEST_OK，不要调用工具。');await page.click('#send');
  try{await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('MAX_LIVE_TEST_OK')&&document.querySelector('#messages .assistant .message-body')?.textContent.trim(),null,{timeout:180000});await page.waitForSelector('#stop',{state:'hidden',timeout:180000});}
  catch(error){console.error(JSON.stringify({phase:'generation',elapsed_ms:Date.now()-began,toast:await page.locator('#toast').innerText(),messages:(await page.locator('#messages').innerText()).slice(-3000),tasks:await page.evaluate(()=>window.localAI.listTasks()),errors}));throw error;}
  const answer=await page.locator('#messages .assistant .message-body').last().innerText();assert.ok(answer.includes('MAX_LIVE_TEST_OK'),'真实模型回复未包含预期标记');let current=(await page.evaluate(()=>window.localAI.listTasks()))[0];assert.equal(current.status,'running');
  page.once('dialog',d=>d.accept());await page.click('#task-finish');await page.waitForFunction(()=>document.querySelector('#task-summary-status').textContent.includes('通过'),null,{timeout:30000});
  current=(await page.evaluate(()=>window.localAI.listTasks()))[0];const trace=await page.evaluate(id=>window.localAI.taskTrace(id),task.id);
  const aerDir=path.join(data,'aer');const files=fs.readdirSync(aerDir).filter(x=>x.endsWith('.json'));const linked=files.some(x=>JSON.parse(fs.readFileSync(path.join(aerDir,x),'utf8')).task_id===task.id);
  assert.equal(current.status,'succeeded');assert.ok(linked);assert.ok(fs.existsSync(path.join(data,'max-agent.sqlite3')));
  console.log(JSON.stringify({real_model:true,model:settingsModel(),elapsed_ms:Date.now()-began,answer,marker_present:answer.includes('MAX_LIVE_TEST_OK'),status:current.status,attempts:trace.attempts?.length,aer_files:files.length,linked,ui_errors:errors.length}));
 }finally{if(app)await app.close();}
})();
function settingsModel(){return 'qwen3.5-9b-the-defiant-fable-uncensored-heretic-neo-imatrix-max-mtp';}
