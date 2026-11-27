'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{_electron:electron}=require('playwright-core');
async function prepare(page){
 await page.waitForFunction(()=>typeof window.localAI?.onWorkspaceCommand==='function');
 await page.click('#new-session');await page.click('#files-open');await page.click('#workspace-command-panel summary');
 await page.waitForFunction(()=>!document.querySelector('#workspace-command-run').disabled);
 await page.evaluate(()=>{window.observedCommandEvents=[];window.localAI.onWorkspaceCommand(e=>window.observedCommandEvents.push(e));});
}
function fixture(){const root=fs.mkdtempSync(path.join(process.cwd(),'.terminal-ui-')),data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({workspace,workspaceExplicit:true,baseUrl:'http://127.0.0.1:19999/v1',model:'mock',mode:'local',sandbox:'read-only'}));return {root,data,workspace};}
test('only a genuine user gesture starts a command, using the selected workspace', {timeout:60000},async()=>{
 const {root,data,workspace}=fixture();let app;
 try{app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${data}`]});const page=await app.firstWindow();await prepare(page);
  assert.equal(await page.evaluate(()=>typeof window.localAI.startWorkspaceCommand),'undefined');
  await page.fill('#workspace-command-input',"Write-Output '中文 marker'; (Get-Location).Path");
  await page.evaluate(()=>document.querySelector('#workspace-command-run').click());
  await page.waitForTimeout(300);assert.equal(await page.evaluate(()=>window.observedCommandEvents.length),0);
  assert.equal(await page.locator('#workspace-command-timeout').inputValue(),'300000');
  for(const timeoutMs of [300000,1800000,7200000,0]){
   await page.waitForFunction(()=>!document.querySelector('#workspace-command-run').disabled);
   await page.selectOption('#workspace-command-timeout',String(timeoutMs));
   await page.evaluate(()=>{window.observedCommandEvents=[];});
   await page.click('#workspace-command-run');
   await page.waitForFunction(()=>window.observedCommandEvents.some(e=>e.type==='done'||e.type==='start-failed'),null,{timeout:30000});
   await page.waitForFunction(()=>window.observedCommandEvents.some(e=>e.type==='started'||e.type==='start-failed'),null,{timeout:10000});
   const events=await page.evaluate(()=>window.observedCommandEvents),failure=events.find(e=>e.type==='start-failed');assert.equal(failure,undefined,JSON.stringify(failure));
   const output=events.filter(e=>e.type==='output').map(e=>e.text).join(''),started=events.find(e=>e.type==='started');assert.equal(events[0].type,'starting');assert.equal(events[0].timeoutMs,timeoutMs);assert.equal(started.timeoutMs,timeoutMs);assert.match(output,/中文 marker/);assert.ok(output.toLowerCase().includes(fs.realpathSync(workspace).toLowerCase()));assert.equal(events.find(e=>e.type==='done').exitCode,0);assert.equal(started.cwd.toLowerCase(),fs.realpathSync(workspace).toLowerCase());
  }
  await page.waitForFunction(()=>!document.querySelector('#workspace-command-run').disabled);
  await page.evaluate(()=>{window.observedCommandEvents=[];const select=document.querySelector('#workspace-command-timeout'),option=document.createElement('option');option.value='123';select.append(option);select.value='123';});
  await page.click('#workspace-command-run');const invalid=await page.evaluate(()=>window.observedCommandEvents);assert.ok(invalid.some(e=>e.type==='input-error'&&/超时设置无效/.test(e.message)));assert.ok(!invalid.some(e=>e.type==='starting'));
 }finally{if(app)await app.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});
test('cancel during delayed startup prevents command execution', {timeout:60000},async()=>{
 const {root,data,workspace}=fixture(),marker=path.join(workspace,'MUST_NOT_EXIST');let app;
 try{app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/terminal-delay-bootstrap.cjs'),`--user-data-dir=${data}`]});const page=await app.firstWindow();await prepare(page);
  await page.fill('#workspace-command-input',"Set-Content -LiteralPath 'MUST_NOT_EXIST' -Value 'unexpected'");await page.click('#workspace-command-run');
  await app.evaluate(async()=>{const deadline=Date.now()+10000;while(!globalThis.releaseTestTerminalProtection){if(Date.now()>deadline)throw Error('protection hook not reached');await new Promise(r=>setTimeout(r,20));}});
  await page.click('#workspace-command-stop');await app.evaluate(()=>globalThis.releaseTestTerminalProtection());
  await page.waitForFunction(()=>window.observedCommandEvents.some(e=>e.type==='start-failed'),null,{timeout:10000});const failure=await page.evaluate(()=>window.observedCommandEvents.find(e=>e.type==='start-failed'));assert.match(failure.message,/命令已取消/);assert.equal(fs.existsSync(marker),false);
 }finally{if(app)await app.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});
