'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {_electron:electron}=require('playwright-core');

function environment(root){
 const systemRoot=process.env.SystemRoot||process.env.SYSTEMROOT;if(!systemRoot)throw Error('SystemRoot unavailable');
 const system32=path.join(systemRoot,'System32'),env={SystemRoot:systemRoot,WINDIR:systemRoot,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[system32,systemRoot,path.join(system32,'WindowsPowerShell','v1.0')].join(';')};
 for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key]);}
 return env;
}
async function cleanup(app,root){
 let closeError;try{if(app)await app.close();}catch(error){closeError=error;}
 const target=path.resolve(root),base=fs.realpathSync(os.tmpdir());
 if(path.dirname(target).toLowerCase()!==base.toLowerCase()||!/^workspace-pages-e2e-[A-Za-z0-9]+$/.test(path.basename(target)))throw Error('拒绝清理非测试目录');
 try{const stat=fs.lstatSync(target);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(target).toLowerCase()!==target.toLowerCase())throw Error('测试目录无效');fs.rmSync(target,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch(error){if(error.code!=='ENOENT')throw error;}
 if(closeError)throw closeError;
}
async function launch(launchElectron=options=>electron.launch(options)){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'workspace-pages-e2e-'));let app;
 try{
  const data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
  for(let i=0;i<1002;i++)fs.writeFileSync(path.join(workspace,'file-'+String(i).padStart(4,'0')+'.txt'),'');
  fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'codex',sandbox:'read-only'}));
  const wrapper=path.join(root,'main.cjs');fs.writeFileSync(wrapper,`const electron=require('electron'),Module=require('module'),original=Module._load;electron.app.requestSingleInstanceLock=()=>true;Module._load=function(name,...args){if(name==='./process-job.cjs')return {protectProcessTree:async()=>({})};if(name==='./max-kernel.cjs')return {startMaxKernel:()=>({call:async()=>({}),close:()=>{}})};if(name==='./max-task-store.cjs')return {MaxTaskStore:class{async migrateLegacy(){}async autoQueue(){return {pending:false}}async getBySession(){return null}}};return original.call(this,name,...args)};require(${JSON.stringify(path.resolve('src/main.cjs'))});`);
  const executable=require('../src/runtime-paths.cjs').electronPath();
  app=await launchElectron({executablePath:executable,args:[wrapper,`--user-data-dir=${data}`],env:environment(root)});
  assert.deepEqual(await app.evaluate(()=>Object.keys(process.env).filter(k=>/API_?KEY|TOKEN|SECRET|PASSWORD|AUTHORIZATION/i.test(k))),[]);
  const page=await app.firstWindow();await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});
  await page.locator('#new-session').click();await page.waitForFunction(()=>!!state.current?.id);
  return {root,workspace,app,page};
 }catch(error){try{await cleanup(app,root);}catch(other){throw new AggregateError([error,other],'启动及清理失败');}throw error;}
}
test('production IPC and renderer load all pages and detect directory changes',{timeout:70000},async()=>{
 const {root,workspace,app,page}=await launch();
 try{
  await page.locator('#files-open').click();await page.locator('#file-page-status').getByText('已显示 1000 / 1002 项').waitFor();
  assert.equal(await page.locator('#file-list .file-item').count(),1000);
  await page.locator('#file-page-more').click();await page.locator('#file-page-status').getByText('已显示 1002 / 1002 项').waitFor();
  assert.equal(await page.locator('#file-list .file-item').count(),1002);
  assert.equal(await page.locator('#file-list .file-item').last().textContent(),'file-1001.txt');
  await page.locator('#files-refresh').click();await page.locator('#file-page-status').getByText('已显示 1000 / 1002 项').waitFor();
  fs.writeFileSync(path.join(workspace,'added.txt'),'');await page.locator('#file-page-more').click();
  await page.locator('#file-error').getByText('目录内容已变化，请刷新后重新浏览').waitFor();
  assert.equal(await page.locator('#file-page-more').isHidden(),true);
 }finally{await cleanup(app,root);assert.equal(fs.existsSync(root),false);}
});
test('fixture cleanup handles launch and window failures',{timeout:30000},async()=>{
 let root,closed=false;
 await assert.rejects(launch(async options=>{root=path.dirname(options.env.TEMP);throw Error('launch failure');}),/launch failure/);
 assert.equal(fs.existsSync(root),false);
 await assert.rejects(launch(async options=>{root=path.dirname(options.env.TEMP);return {evaluate:async()=>[],firstWindow:async()=>{throw Error('window failure');},close:async()=>{closed=true;}};}),/window failure/);
 assert.equal(closed,true);assert.equal(fs.existsSync(root),false);
 await assert.rejects(cleanup(null,fs.realpathSync(os.tmpdir())),/拒绝清理/);
});
