'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {_electron:electron}=require('playwright-core');

test('detached terminal remains bound when chat changes and ignores synthetic keys',{timeout:90000},async()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'detached-pty-test-'));
 let app,terminalPage;
 const data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
 const systemRoot=process.env.SystemRoot||process.env.SYSTEMROOT,system32=path.join(systemRoot,'System32');
 const env={SystemRoot:systemRoot,WINDIR:systemRoot,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[system32,systemRoot,path.join(system32,'WindowsPowerShell','v1.0')].join(';')};
 for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){env[k]=path.join(root,k.toLowerCase());fs.mkdirSync(env[k]);}
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'codex',sandbox:'read-only'}));
 const wrapper=path.join(root,'main.cjs'),main=path.resolve('src/main.cjs');
 fs.writeFileSync(wrapper,`const electron=require('electron'),Module=require('module'),original=Module._load;electron.app.requestSingleInstanceLock=()=>true;Module._load=function(name,...args){if(name==='./process-job.cjs')return {protectProcessTree:async()=>({})};if(name==='./max-kernel.cjs')return {startMaxKernel:()=>({call:async()=>({}),close:()=>{}})};if(name==='./max-task-store.cjs')return {MaxTaskStore:class{async migrateLegacy(){}async list(){return []}async autoQueue(){return {pending:false}}async getBySession(){return null}}};if(name==='./detached-terminal.cjs'){const real=original.call(this,name,...args);return {registerDetachedTerminals(options){return real.registerDetachedTerminals({...options,Menu:{buildFromTemplate(items){return {popup(){items[0].click()}}}}})}}}return original.call(this,name,...args)};require(${JSON.stringify(main)});`);
 try{
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[wrapper,`--user-data-dir=${data}`],env});
  const page=await app.firstWindow();await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});
  await page.locator('#new-session').click();const first=await page.evaluate(()=>state.current.id);
  await page.locator('#files-open').click();await page.locator('#workspace-pty-panel summary').click();
  const pending=app.waitForEvent('window');await page.locator('#detached-terminal-open').click();terminalPage=await pending;
  await terminalPage.waitForFunction(()=>document.querySelector('#status')?.textContent==='终端运行中',null,{timeout:30000});
  assert.ok((await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>w.getTitle()))).some(title=>title.includes(first)));
  const input=terminalPage.locator('.xterm-helper-textarea');await input.focus();
  await terminalPage.keyboard.type("Write-Output ('DETACHED_'+'FIRST')");await terminalPage.keyboard.press('Enter');
  await terminalPage.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('DETACHED_FIRST'),null,{timeout:20000});
  await page.locator('#new-session').click();const second=await page.evaluate(()=>state.current.id);assert.notEqual(second,first);
  assert.ok((await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>w.getTitle()))).some(title=>title.includes(first)));await input.focus();
  await input.evaluate(node=>{for(const c of 'SYNTHETIC_BAD')node.dispatchEvent(new KeyboardEvent('keydown',{key:c,bubbles:true}));});
  await terminalPage.keyboard.type("Write-Output ('DETACHED_'+'SECOND')");await terminalPage.keyboard.press('Enter');
  await terminalPage.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('DETACHED_SECOND'),null,{timeout:20000});
  assert.doesNotMatch(await terminalPage.locator('.xterm-rows').innerText(),/SYNTHETIC_BAD/);
  await terminalPage.keyboard.type('exit');await terminalPage.keyboard.press('Enter');
  await terminalPage.getByText('终端已结束',{exact:false}).waitFor({timeout:20000});await terminalPage.close();terminalPage=null;
 }finally{
  if(terminalPage&&!terminalPage.isClosed()){try{await terminalPage.locator('.xterm-helper-textarea').focus();await terminalPage.keyboard.press('Control+c');await terminalPage.keyboard.type('exit');await terminalPage.keyboard.press('Enter');await terminalPage.getByText('终端已结束',{exact:false}).waitFor({timeout:10000});}catch{}try{await terminalPage.close();}catch{}}
  if(app){const child=app.process();if(!child||!Number.isInteger(child.pid))throw Error('测试进程句柄不可用，保留临时目录');await app.close();if(child.exitCode===null&&child.signalCode===null)throw Error('测试进程未退出，保留临时目录');}
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^detached-pty-test-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('拒绝清理非测试目录');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
