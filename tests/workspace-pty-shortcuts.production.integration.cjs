'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {_electron:electron}=require('playwright-core');

function isolatedEnvironment(root){
 const systemRoot=process.env.SystemRoot||process.env.SYSTEMROOT;
 if(!systemRoot)throw Error('SystemRoot unavailable');
 const system32=path.join(systemRoot,'System32');
 const env={SystemRoot:systemRoot,WINDIR:systemRoot,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[system32,systemRoot,path.join(system32,'WindowsPowerShell','v1.0')].join(';')};
 for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key],{recursive:true});}
 return env;
}
async function cleanup(app,root){
 let closeError;
 try{if(app)await app.close();}catch(error){closeError=error;}
 const base=fs.realpathSync(os.tmpdir()),resolved=path.resolve(root);
 if(path.dirname(resolved).toLowerCase()!==base.toLowerCase()||!/^workspace-pty-e2e-[A-Za-z0-9]+$/.test(path.basename(resolved)))throw Error('拒绝清理非测试临时目录');
 try{const stat=fs.lstatSync(resolved);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(resolved).toLowerCase()!==resolved.toLowerCase())throw Error('测试临时目录无效');fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch(error){if(error.code!=='ENOENT')throw error;}
 if(closeError)throw closeError;
}
async function launch(mode='real',launchElectron=options=>electron.launch(options)){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'workspace-pty-e2e-'));let app;
 try{
 const data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'codex',sandbox:'read-only'}));
 const wrapper=path.join(root,'main.cjs');
 fs.writeFileSync(wrapper,`const electron=require('electron'),Module=require('module'),original=Module._load;electron.app.requestSingleInstanceLock=()=>true;global.__ptyResizes=[];global.__ptyStops=[];global.__ptyWrites=[];Module._load=function(name,...args){if(name==='./process-job.cjs')return {protectProcessTree:async()=>({})};if(name==='./workspace-pty.cjs'){const real=original.call(this,name,...args);return {createWorkspacePty:(...params)=>{const service=real.createWorkspacePty(...params),mode=${JSON.stringify(mode)};if(mode==='fail')service.start=()=>{throw Error('fixture startup failure');};if(mode==='quick')service.start=({emit,owner})=>{const id='fixture-fast-id';queueMicrotask(()=>{emit({type:'data',id,sessionId:owner.sessionId,data:'FAST_EXIT_MARKER'});emit({type:'exit',id,sessionId:owner.sessionId,exitCode:0});});return {id};};const write=service.write;service.write=(...p)=>{global.__ptyWrites.push(p[0].data);return write(...p);};const resize=service.resize;service.resize=(...p)=>{global.__ptyResizes.push(p[0]);return resize(...p);};const stop=service.stop;service.stop=(...p)=>{global.__ptyStops.push(p[0]);return stop(...p);};return service;}};}return original.call(this,name,...args)};require(${JSON.stringify(path.resolve('src/main.cjs'))});`);
 const hook=`if(name==='./max-kernel.cjs')return {startMaxKernel:()=>({call:async()=>({}),close:()=>{}})};if(name==='./max-task-store.cjs')return {MaxTaskStore:class{async migrateLegacy(){}async autoQueue(){return {pending:false}}async getBySession(){return null}}};`;
 fs.writeFileSync(wrapper,fs.readFileSync(wrapper,'utf8').replace("if(name==='./process-job.cjs')",hook+"if(name==='./process-job.cjs')"));
 const executable=require('../src/runtime-paths.cjs').electronPath();
 const env=isolatedEnvironment(root);assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.DEEPSEEK_API_KEY,undefined);
 app=await launchElectron({executablePath:executable,args:[wrapper,`--user-data-dir=${data}`],env});const page=await app.firstWindow();
 assert.deepEqual(await app.evaluate(()=>Object.keys(process.env).filter(k=>/API_?KEY|TOKEN|SECRET|PASSWORD|AUTHORIZATION/i.test(k))),[]);
 await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});
 await page.locator('#new-session').click();await page.waitForFunction(()=>!!state.current?.id);
 await page.locator('#files-open').click();await page.locator('#workspace-pty-panel > summary').click();
 return {app,page,root};
 }catch(error){try{await cleanup(app,root);}catch(cleanupError){throw new AggregateError([error,cleanupError],'测试启动及清理失败');}throw error;}
}

test('production terminal sends Ctrl+C and F keys but not Ctrl+Shift+C',{timeout:70000},async()=>{
 const {app,page,root}=await launch();try{
  await page.locator('#workspace-pty-start').click();await page.waitForSelector('.workspace-pty-screen .xterm-helper-textarea');await page.waitForTimeout(1800);
  assert.equal(await page.evaluate(()=>typeof navigator.clipboard?.writeText),'function');await page.locator('.xterm-helper-textarea').focus();await app.evaluate(()=>{global.__ptyWrites=[]});
  await page.keyboard.press('Control+Shift+C');await page.waitForTimeout(300);
  assert.deepEqual(await app.evaluate(()=>global.__ptyWrites),[]);
  await page.keyboard.press('Control+C');await page.keyboard.press('F1');await page.keyboard.press('F12');
  await page.keyboard.press('Control+ArrowLeft');await page.keyboard.press('Control+ArrowRight');await page.keyboard.press('Shift+ArrowUp');await page.keyboard.press('Shift+Tab');await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);assert.deepEqual(await app.evaluate(()=>global.__ptyWrites),['\x03','\x1bOP','\x1b[24~','\x1b[1;5D','\x1b[1;5C','\x1b[1;2A','\x1b[Z','\x1b[B']);
  await page.locator('#workspace-pty-stop').click();await page.waitForFunction(()=>document.querySelector('#workspace-pty-status')?.textContent.includes('终端已结束'),null,{timeout:15000});
 }finally{await cleanup(app,root);assert.equal(fs.existsSync(root),false);}
});


test('startup failures close owned app and remove only the fixture directory',async()=>{
 let fixtureRoot,closed=false;
 await assert.rejects(launch('real',async options=>{fixtureRoot=path.dirname(options.env.TEMP);return {firstWindow:async()=>{throw Error('fixture failure');},close:async()=>{closed=true;}};}),/fixture failure/);
 assert.equal(closed,true);assert.equal(fs.existsSync(fixtureRoot),false);
 await assert.rejects(launch('real',async options=>{fixtureRoot=path.dirname(options.env.TEMP);throw Error('launch failure');}),/launch failure/);
 assert.equal(fs.existsSync(fixtureRoot),false);
 await assert.rejects(cleanup(null,fs.realpathSync(os.tmpdir())),/拒绝清理/);
});

