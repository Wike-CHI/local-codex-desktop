'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {_electron:electron}=require('playwright-core');
test('trusted insertText and physical keys each send text exactly once',{timeout:70000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-pty-insert-'));
 const data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'codex',sandbox:'read-only'}));
 const wrapper=path.join(root,'main.cjs');fs.writeFileSync(wrapper,`const electron=require('electron'),Module=require('module'),original=Module._load;electron.app.requestSingleInstanceLock=()=>true;Module._load=function(name,...args){if(name==='./process-job.cjs')return {protectProcessTree:async()=>({})};return original.call(this,name,...args);};require(${JSON.stringify(path.resolve('src/main.cjs'))});`);
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[wrapper,`--user-data-dir=${data}`]});
 try{
  const page=await app.firstWindow();await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});
  await page.locator('#new-session').click();await page.waitForFunction(()=>!!state.current?.id);await page.locator('#files-open').click();await page.locator('#workspace-pty-panel > summary').click();await page.locator('#workspace-pty-start').click();
  await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');await page.waitForTimeout(1500);await page.locator('.xterm-helper-textarea').focus();
  await page.evaluate(()=>{const el=document.querySelector('.xterm-helper-textarea');el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:'SYNTHETIC_INJECTION'}));document.execCommand('insertText',false,'EXEC_COMMAND_INJECTION');});
  await page.keyboard.insertText("$textViaInsert = 'hello'");await page.keyboard.press('Enter');
  await page.keyboard.type("Write-Output (('INSERT_'+'RESULT=') + $textViaInsert)");await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#workspace-pty-screens')?.textContent?.includes('INSERT_RESULT=hello'),null,{timeout:10000});
  const contents=await page.locator('#workspace-pty-screens').textContent();assert.match(contents,/INSERT_RESULT=hello/);assert.doesNotMatch(contents,/SYNTHETIC_INJECTION|EXEC_COMMAND_INJECTION/);
 }finally{await app.close().catch(()=>{});}
});
