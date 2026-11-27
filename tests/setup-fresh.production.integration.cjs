'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process');
const {chromium}=require('playwright-core');
test('fresh Unicode checkout installs and starts the real desktop',{timeout:600000},async()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-fresh-')),checkout=path.join(root,'新 İ checkout'),local=path.join(root,'local'),data=path.join(root,'profile'),workspace=path.join(root,'workspace');
 for(const dir of [checkout,local,data,workspace])fs.mkdirSync(dir);
 const project=path.resolve(__dirname,'..');
 for(const item of ['src','renderer','vendor'])fs.cpSync(path.join(project,item),path.join(checkout,item),{recursive:true,filter:s=>!/(?:^|[\\/])(?:\.venv|__pycache__|\.pytest_cache|\.ruff_cache)(?:[\\/]|$)/i.test(s)});
 for(const item of ['package.json','package-lock.json','setup.ps1'])fs.copyFileSync(path.join(project,item),path.join(checkout,item));
 const system=process.env.SystemRoot||process.env.SYSTEMROOT,system32=path.join(system,'System32'),env={OS:'Windows_NT',SystemRoot:system,WINDIR:system,LOCALAPPDATA:local,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[path.dirname(process.execPath),system32,system].join(';')};
 const npm=execFileSync(path.join(system32,'where.exe'),['npm.cmd'],{encoding:'utf8'}).trim().split(/\r?\n/)[0];env.PATH=[path.dirname(npm),env.PATH].join(';');
 for(const key of ['HOME','USERPROFILE','APPDATA','TEMP','TMP']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key]);}
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:1/v1',model:'mock',workspace,workspaceExplicit:true,mode:'local',sandbox:'read-only'}));
 let child,browser;
 async function run(file,args,options={}){return await new Promise((resolve,reject)=>{const p=spawn(file,args,{cwd:checkout,env,windowsHide:true,stdio:['ignore','pipe','pipe'],...options});let out='';p.stdout?.on('data',x=>out=(out+x).slice(-5000));p.stderr?.on('data',x=>out=(out+x).slice(-5000));p.once('error',reject);p.once('exit',code=>resolve({code,out}));});}
 try {
  const ps=path.join(system32,'WindowsPowerShell','v1.0','powershell.exe'),installed=await run(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(checkout,'setup.ps1')]);
  assert.equal(installed.code,0,'fresh setup failed: '+installed.out);
  const markerCheck=await run(process.execPath,['-e',"const m=require('./src/install-marker.cjs');if(!m.verify())process.exit(1);process.stdout.write(m.markerPath())"]);
  assert.equal(markerCheck.code,0,'setup must generate valid marker: '+markerCheck.out);
  const hook=path.join(root,'hook.cjs');fs.writeFileSync(hook,`const cp=require('node:child_process'),orig=cp.spawn,path=require('node:path');cp.spawn=function(file,args,options){if(path.basename(file).toLowerCase()==='electron.exe'){args=[...args,${JSON.stringify('--user-data-dir='+data)},'--remote-debugging-port=0'];options={...options,env:{...options.env}};delete options.env.NODE_OPTIONS;}return orig.call(this,file,args,options)};`);
  const startEnv={...env,NODE_OPTIONS:`--require "${hook.replace(/\\/g,'/')}"`};
  startEnv.PATH=[path.dirname(npm),startEnv.PATH].join(';');child=spawn(env.COMSPEC,['/d','/s','/c','npm.cmd start'],{cwd:checkout,env:startEnv,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',x=>output=(output+x).slice(-5000));child.stderr.on('data',x=>output=(output+x).slice(-5000));
  const portFile=path.join(data,'DevToolsActivePort'),deadline=Date.now()+30000;while(!fs.existsSync(portFile)&&Date.now()<deadline){if(child.exitCode!==null)throw Error('desktop exited: '+output);await new Promise(r=>setTimeout(r,50));}
  assert.ok(fs.existsSync(portFile),'desktop did not start: '+output);const port=Number(fs.readFileSync(portFile,'utf8').split(/\r?\n/)[0]);browser=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const ctx=browser.contexts()[0],page=ctx.pages()[0]||await ctx.waitForEvent('page');await page.waitForFunction(()=>typeof state!=='undefined'&&!!state.settings?.workspace,null,{timeout:30000});assert.equal(await page.evaluate(()=>state.settings.workspace),workspace);
  await page.locator('#new-session').click();await page.waitForFunction(()=>!!state.current?.id,null,{timeout:15000});assert.ok(fs.existsSync(path.join(data,'max-agent.sqlite3')));
  const cdp=await browser.newBrowserCDPSession();await cdp.send('Browser.close').catch(()=>{});await browser.close().catch(()=>{});browser=null;
  const until=Date.now()+10000;while(child.exitCode===null&&child.signalCode===null&&Date.now()<until)await new Promise(r=>setTimeout(r,50));assert.ok(child.exitCode!==null||child.signalCode!==null,'owned npm process did not exit');
 }finally{
  await browser?.close().catch(()=>{});if(child&&child.exitCode===null&&child.signalCode===null){child.kill();throw Error('owned test process did not exit; retaining directory');}
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-fresh-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
