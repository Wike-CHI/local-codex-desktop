'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {_electron:electron}=require('playwright-core');
const {electronPath}=require('../src/runtime-paths.cjs');

test('clean desktop profile starts its actual MAX kernel and creates a session',{timeout:60000},async()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'local-codex-open-start-'));
 const data=path.join(root,'data'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
 const sys=process.env.SystemRoot||process.env.SYSTEMROOT;
 const env={SystemRoot:sys,WINDIR:sys,LOCALAPPDATA:process.env.LOCALAPPDATA,COMSPEC:path.join(sys,'System32','cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[path.join(sys,'System32'),sys].join(';')};
 for(const key of ['HOME','USERPROFILE','APPDATA','TEMP','TMP']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key]);}
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'local',sandbox:'read-only'}));
 let app;
 try {
  app=await electron.launch({executablePath:electronPath(),args:[path.resolve('.'),`--user-data-dir=${data}`],env});
  const page=await app.firstWindow();
  await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});
  assert.equal(await page.evaluate(()=>state.settings.workspace),workspace);
  await page.locator('#new-session').click();
  await page.waitForFunction(()=>!!state.current?.id,null,{timeout:15000});
  assert.ok(fs.existsSync(path.join(data,'max-agent.sqlite3')),'actual MAX database was created');
 } finally {
  if(app){const child=app.process();await app.evaluate(({app})=>app.exit(0)).catch(()=>{});await app.close().catch(()=>{});if(child&&child.exitCode===null&&child.signalCode===null)throw Error('test Electron did not exit; retaining test directory');}
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^local-codex-open-start-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to clean non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
