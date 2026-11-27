'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn,spawnSync,execFileSync}=require('node:child_process');
const {chromium}=require('playwright-core');

test('npm start opens isolated desktop with the real MAX kernel',{timeout:60000},async()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'local-codex-npm-start-'));
 const data=path.join(root,'profile'),workspace=path.join(root,'workspace');fs.mkdirSync(data);fs.mkdirSync(workspace);
 const system=process.env.SystemRoot||process.env.SYSTEMROOT,env={SystemRoot:system,WINDIR:system,LOCALAPPDATA:process.env.LOCALAPPDATA,COMSPEC:path.join(system,'System32','cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[path.dirname(process.execPath),path.join(system,'System32'),system].join(';')};
 for(const name of ['HOME','USERPROFILE','APPDATA','TEMP','TMP']){env[name]=path.join(root,name.toLowerCase());fs.mkdirSync(env[name]);}
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'local',sandbox:'read-only'}));
 // Only add an isolated profile and ephemeral debugging port to the actual launcher.
 // The Electron and MAX modules themselves are not replaced.
 const hook=path.join(root,'hook.cjs');fs.writeFileSync(hook,`const cp=require('node:child_process'),original=cp.spawn,path=require('node:path');cp.spawn=function(file,args,options){if(path.basename(file).toLowerCase()==='electron.exe'){args=[...args,${JSON.stringify('--user-data-dir='+data)},'--remote-debugging-port=0'];options={...options,env:{...options.env}};delete options.env.NODE_OPTIONS;}return original.call(this,file,args,options)};`);
 env.NODE_OPTIONS=`--require "${hook.replace(/\\/g,'/')}"`;
 const npm=execFileSync(path.join(system,'System32','where.exe'),['npm.cmd'],{encoding:'utf8'}).trim().split(/\r?\n/)[0];assert.ok(fs.existsSync(npm),'npm.cmd is required');env.PATH=[path.dirname(npm),env.PATH].join(';');
 const child=spawn(env.COMSPEC,['/d','/s','/c','npm.cmd start'],{cwd:path.resolve('.'),env,stdio:['ignore','pipe','pipe'],windowsHide:true});let output='';child.stdout.on('data',x=>output=(output+x).slice(-8000));child.stderr.on('data',x=>output=(output+x).slice(-8000));let browser;
 try {
  const portFile=path.join(data,'DevToolsActivePort'),deadline=Date.now()+30000;
  while(!fs.existsSync(portFile)&&Date.now()<deadline){if(child.exitCode!==null)throw Error('npm start exited before desktop readiness: '+output);await new Promise(r=>setTimeout(r,50));}
  assert.ok(fs.existsSync(portFile),'desktop debug endpoint was not created');
  const port=Number(fs.readFileSync(portFile,'utf8').split(/\r?\n/)[0]);assert.ok(port>0&&port<65536);
  browser=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context=browser.contexts()[0],page=context.pages()[0]||await context.waitForEvent('page');
  await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:20000});
  assert.equal(await page.evaluate(()=>state.settings.workspace),workspace);
  await page.locator('#new-session').click();await page.waitForFunction(()=>!!state.current?.id,null,{timeout:15000});
  assert.ok(fs.existsSync(path.join(data,'max-agent.sqlite3')),'actual MAX database was created');
  const setupEnv={...env,OS:'Windows_NT'};delete setupEnv.NODE_OPTIONS;
  const ps=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const setup=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.resolve('setup.ps1')],{encoding:'utf8',env:setupEnv,windowsHide:true,timeout:30000});
  assert.notEqual(setup.status,0,'setup must refuse to alter an existing running installation');
  assert.match(setup.stderr,/fresh checkout/i);
  assert.ok(await page.evaluate(()=>!!state.current?.id),'running desktop remains usable after refused setup');
  const cdp=await browser.newBrowserCDPSession();await cdp.send('Browser.close').catch(()=>{});await browser.close().catch(()=>{});browser=null;
  const until=Date.now()+10000;while(child.exitCode===null&&child.signalCode===null&&Date.now()<until)await new Promise(r=>setTimeout(r,50));
  assert.ok(child.exitCode!==null||child.signalCode!==null,'owned npm process did not exit');
 } finally {
  await browser?.close().catch(()=>{});
  if(child.exitCode===null&&child.signalCode===null){child.kill();throw Error('owned npm process did not exit; preserving isolated profile');}
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^local-codex-npm-start-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to clean non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
