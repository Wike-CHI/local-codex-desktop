'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {_electron:electron}=require('playwright-core');

async function launch(mode='real'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-pty-e2e-'));
 const data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'codex',sandbox:'read-only'}));
 const wrapper=path.join(root,'main.cjs');
 fs.writeFileSync(wrapper,`const electron=require('electron'),Module=require('module'),original=Module._load;electron.app.requestSingleInstanceLock=()=>true;global.__ptyResizes=[];global.__ptyStops=[];Module._load=function(name,...args){if(name==='./process-job.cjs')return {protectProcessTree:async()=>({})};if(name==='./workspace-pty.cjs'){const real=original.call(this,name,...args);return {createWorkspacePty:(...params)=>{const service=real.createWorkspacePty(...params),mode=${JSON.stringify(mode)};if(mode==='fail')service.start=()=>{throw Error('fixture startup failure');};if(mode==='quick')service.start=({emit,owner})=>{const id='fixture-fast-id';queueMicrotask(()=>{emit({type:'data',id,sessionId:owner.sessionId,data:'FAST_EXIT_MARKER'});emit({type:'exit',id,sessionId:owner.sessionId,exitCode:0});});return {id};};const resize=service.resize;service.resize=(...p)=>{global.__ptyResizes.push(p[0]);return resize(...p);};const stop=service.stop;service.stop=(...p)=>{global.__ptyStops.push(p[0]);return stop(...p);};return service;}};}return original.call(this,name,...args)};require(${JSON.stringify(path.resolve('src/main.terminal.cjs'))});`);
 const hook=`if(name==='./max-task-store.cjs'){const real=original.call(this,name,...args),Base=real.MaxTaskStore;return {...real,MaxTaskStore:class extends Base{async getBySession(id){if(global.__blockDeleteId===id){global.__blockDeleteId=null;global.__deleteEntered=true;await new Promise(resolve=>{global.__releaseDelete=resolve;});}return super.getBySession(id);}}};}`;
 fs.writeFileSync(wrapper,fs.readFileSync(wrapper,'utf8').replace("if(name==='./process-job.cjs')",hook+"if(name==='./process-job.cjs')"));
 const executable=require('../src/runtime-paths.cjs').electronPath();
 const app=await electron.launch({executablePath:executable,args:[wrapper,`--user-data-dir=${data}`]});const page=await app.firstWindow();
 await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});
 await page.locator('#new-session').click();await page.waitForFunction(()=>!!state.current?.id);
 await page.locator('#files-open').click();await page.locator('#workspace-pty-panel > summary').click();
 return {app,page,root};
}
async function expectText(page,text){await page.waitForFunction(expected=>document.querySelector('#workspace-pty-screens')?.textContent?.includes(expected),text,{timeout:15000});}

test('actual Electron terminal accepts trusted input, preserves state, resizes and stops',{timeout:70000},async()=>{
 const {app,page}=await launch();try{
  assert.deepEqual(await page.evaluate(()=>({start:typeof window.localAI.startTerminal,write:typeof window.localAI.writeTerminal,stop:typeof window.localAI.stopTerminal})),{start:'undefined',write:'undefined',stop:'undefined'});
  await page.evaluate(()=>document.querySelector('#workspace-pty-start').click());await page.waitForTimeout(400);assert.equal(await page.locator('.workspace-pty-screen').count(),0,'synthetic click must not start terminal');
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');await page.waitForTimeout(1800);
  const area=page.locator('.workspace-pty-screen .xterm-helper-textarea');await area.focus();
  await page.evaluate(()=>{const el=document.querySelector('.xterm-helper-textarea');for(const key of 'INJECTION_CHECK')el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});
  await page.waitForTimeout(250);assert.ok(!(await page.locator('#workspace-pty-screens').textContent()).includes('INJECTION_CHECK'),'synthetic keyboard input must be ignored');
  await page.keyboard.type('$ptyTestValue = 4242');await page.keyboard.press('Enter');await page.waitForTimeout(300);
  await page.keyboard.type("Write-Output (('E2E_'+'STATE=') + $ptyTestValue)");await page.keyboard.press('Enter');await expectText(page,'E2E_STATE=4242');
  const before=await app.evaluate(()=>global.__ptyResizes.length);
  await page.setViewportSize({width:1100,height:750});await page.waitForTimeout(600);const sizes=await app.evaluate(()=>global.__ptyResizes);assert.ok(sizes.length>before,'viewport resize must reach backend');assert.ok(sizes.every(s=>s.cols>=2&&s.rows>=2));
  await page.locator('#workspace-pty-stop').click();await page.waitForFunction(()=>document.querySelector('#workspace-pty-status')?.textContent.includes('终端已结束'),null,{timeout:15000});
 }finally{await app.close().catch(()=>{});}
});
for(const [mode,expected] of [['fail','启动失败'],['quick','终端已结束']])test(`startup ${mode} remains visible after ready handshake`,{timeout:40000},async()=>{
 const {app,page}=await launch(mode);try{await page.locator('#workspace-pty-start').click();await page.waitForFunction(s=>document.querySelector('#workspace-pty-status')?.textContent.includes(s),expected,{timeout:15000});if(mode==='quick')await expectText(page,'FAST_EXIT_MARKER');}finally{await app.close().catch(()=>{});}
});

test('renderer reload stops its own active shell and allows a new terminal',{timeout:70000},async()=>{
 const {app,page,root}=await launch();
 const sentinel=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
 const marker=path.join(root,'unexpected-completion.txt');
 try{
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');await page.waitForTimeout(1500);
  await page.locator('.xterm-helper-textarea').focus();
  const quoted=marker.replace(/'/g,"''");
  await page.keyboard.type(`Write-Output ('BEFORE_'+'SLEEP'); Start-Sleep -Seconds 8; [IO.File]::WriteAllText('${quoted}','ran')`);
  await page.keyboard.press('Enter');await expectText(page,'BEFORE_SLEEP');
  await page.reload();await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.current?.id,null,{timeout:20000});
  await page.waitForTimeout(9500);
  assert.equal(fs.existsSync(marker),false,'old shell must not continue the in-flight command');
  assert.equal(sentinel.exitCode,null,'unrelated test-owned process must remain running');
  assert.ok((await app.evaluate(()=>global.__ptyStops)).length>=1,'renderer reload must request terminal stop');
  await page.locator('#files-open').click();await page.locator('#workspace-pty-panel > summary').click();
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea',{timeout:15000});
  await page.waitForTimeout(1500);await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type("Write-Output ('RESTART_'+'OK')");await page.keyboard.press('Enter');await expectText(page,'RESTART_OK');
  await page.locator('#workspace-pty-stop').click();await page.waitForFunction(()=>document.querySelector('#workspace-pty-status')?.textContent.includes('终端已结束'),null,{timeout:15000});
 }finally{sentinel.kill();await app.close().catch(()=>{});}
});

test('renderer crash stops its own active shell and allows a new terminal',{timeout:70000},async()=>{
 const {app,page,root}=await launch();
 const sentinel=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
 const marker=path.join(root,'unexpected-after-crash.txt');
 try{
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');await page.waitForTimeout(1500);
  await page.locator('.xterm-helper-textarea').focus();
  const quoted=marker.replace(/'/g,"''");
  await page.keyboard.type(`Write-Output ('CRASH_'+'READY'); Start-Sleep -Seconds 8; [IO.File]::WriteAllText('${quoted}','ran')`);
  await page.keyboard.press('Enter');await expectText(page,'CRASH_READY');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  await new Promise(resolve=>setTimeout(resolve,9500));
  assert.equal(fs.existsSync(marker),false,'old shell must not continue after renderer crash');
  assert.equal(sentinel.exitCode,null,'unrelated test-owned process must remain running');
  assert.ok((await app.evaluate(()=>global.__ptyStops)).length>=1,'renderer crash must request terminal stop');
  await app.evaluate(async({BrowserWindow})=>{const wc=BrowserWindow.getAllWindows()[0].webContents;await new Promise(resolve=>{wc.once('did-finish-load',resolve);wc.reload();});});
  const deadline=Date.now()+15000;
  while(Date.now()<deadline&&!await app.evaluate(async({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("typeof state!=='undefined' && !!state.current?.id")))await new Promise(resolve=>setTimeout(resolve,100));
  const result=await app.evaluate(async({BrowserWindow})=>{
   const wc=BrowserWindow.getAllWindows()[0].webContents,debug=wc.debugger;
   debug.attach('1.3');
   async function click(selector){const rect=await wc.executeJavaScript(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);await debug.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...rect});await debug.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...rect});}
   try{
    await click('#files-open');await click('#workspace-pty-panel > summary');await click('#workspace-pty-start');
    const until=Date.now()+15000;let present=false;while(Date.now()<until&&!present){await new Promise(resolve=>setTimeout(resolve,100));present=await wc.executeJavaScript("!!document.querySelector('.workspace-pty-screen .xterm-helper-textarea')");}
    if(!present)return {started:false};await click('#workspace-pty-stop');return {started:true};
   }finally{debug.detach();}
  });
  assert.equal(result.started,true,'new terminal must start after renderer recovery');
 }finally{sentinel.kill();await app.close().catch(()=>{});}
});

test('returning to an old session makes disabled terminal input visible',{timeout:50000},async()=>{
 const {app,page}=await launch();try{
  const oldSession=await page.evaluate(()=>state.current.id);
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');await page.waitForTimeout(1500);
  await page.locator('#new-session').click();await page.waitForFunction(id=>state.current?.id!==id,oldSession);
  await page.locator('.session-select').nth(1).click();await page.waitForFunction(id=>state.current?.id===id,oldSession);
  await page.locator('#files-open').click();
  if(!await page.locator('#workspace-pty-panel').evaluate(el=>el.open))await page.locator('#workspace-pty-panel > summary').click();
  await page.waitForFunction(()=>document.querySelector('#workspace-pty-status')?.textContent.includes('输入已禁用'),null,{timeout:10000});
  await page.locator('.workspace-pty-screen:not([hidden]) .xterm-helper-textarea').focus();
  await page.keyboard.type("Write-Output ('MUST_'+'NOT_RUN')");await page.keyboard.press('Enter');await page.waitForTimeout(600);
  assert.ok(!(await page.locator('#workspace-pty-screens').textContent()).includes('MUST_NOT_RUN'));
  await page.locator('#workspace-pty-stop').click();await page.waitForFunction(()=>document.querySelector('#workspace-pty-status')?.textContent.includes('终端已结束'),null,{timeout:15000});
 }finally{await app.close().catch(()=>{});}
});

test('deletion rechecks terminal after asynchronous task lookup',{timeout:45000},async()=>{
 const {app,page}=await launch();try{
  const id=await page.evaluate(()=>state.current.id);
  await app.evaluate((_,sessionId)=>{global.__deleteEntered=false;global.__blockDeleteId=sessionId;},id);
  await page.evaluate(sessionId=>{window.__deleteResult=window.localAI.deleteSession(sessionId).then(()=>({ok:true}),error=>({ok:false,message:String(error.message)}));},id);
  const deadline=Date.now()+10000;while(Date.now()<deadline&&!await app.evaluate(()=>global.__deleteEntered))await page.waitForTimeout(50);
  assert.equal(await app.evaluate(()=>global.__deleteEntered),true,'deletion must be waiting at task lookup');
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');
  await app.evaluate(()=>global.__releaseDelete());
  const result=await page.evaluate(()=>window.__deleteResult);
  assert.equal(result.ok,false);assert.match(result.message,/关闭.*交互终端/);
  assert.ok(await page.evaluate(sessionId=>window.localAI.getSession(sessionId),id),'session must remain');
  await page.locator('#workspace-pty-stop').click();await page.waitForFunction(()=>document.querySelector('#workspace-pty-status')?.textContent.includes('终端已结束'),null,{timeout:15000});
 }finally{await app.close().catch(()=>{});}
});
