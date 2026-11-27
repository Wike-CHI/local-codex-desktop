'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn,spawnSync}=require('node:child_process');
const {runtimeRoot}=require('../src/runtime-paths.cjs');
const project=path.resolve(__dirname,'..'),launcher=path.join(project,'src','launch.cjs');
test('start and setup share an exclusive lock, with crash left fail-closed',{timeout:15000},async()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-launch-lock-')),local=path.join(root,'local');fs.mkdirSync(local);
 const runtime=runtimeRoot(project,local),lock=path.join(runtime,'setup.lock'),exe=path.join(runtime,'electron-45.4.1','electron.exe'),python=path.join(runtime,'max-agent-venv','Scripts','python.exe');
 fs.mkdirSync(path.dirname(exe),{recursive:true});fs.mkdirSync(path.dirname(python),{recursive:true});fs.writeFileSync(exe,'fixture');fs.writeFileSync(python,'fixture');
 fs.writeFileSync(path.join(path.dirname(exe),'icudtl.dat'),'fixture');
 const oldLocal=process.env.LOCALAPPDATA;try{process.env.LOCALAPPDATA=local;require('../src/install-marker.cjs').write(project);}finally{if(oldLocal===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=oldLocal;}
 const marker=path.join(root,'paused'),hook=path.join(root,'hook.cjs');
 fs.writeFileSync(hook,`const cp=require('node:child_process'),fs=require('node:fs');cp.spawn=()=>{fs.writeFileSync(${JSON.stringify(marker)},'paused');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);};`);
 const system=process.env.SystemRoot||process.env.SYSTEMROOT,env={SystemRoot:system,WINDIR:system,LOCALAPPDATA:local,PATH:path.join(system,'System32')};
 let child;
 try {
  child=spawn(process.execPath,['--require',hook,launcher],{env,windowsHide:true,stdio:'ignore'});
  const deadline=Date.now()+5000;while(!fs.existsSync(marker)&&Date.now()<deadline){if(child.exitCode!==null)throw Error('fixture launcher exited');await new Promise(r=>setTimeout(r,20));}
  assert.ok(fs.existsSync(marker),'first start must reach spawn while holding the lock');assert.ok(fs.existsSync(lock));
  const concurrent=spawnSync(process.execPath,[launcher],{env,encoding:'utf8',windowsHide:true,timeout:5000});
  assert.notEqual(concurrent.status,0);assert.match(concurrent.stderr,/setup.lock/);assert.ok(fs.existsSync(lock),'failed contender must not remove owner lock');
  child.kill();await new Promise(resolve=>child.once('exit',resolve));assert.ok(fs.existsSync(lock),'crash must retain lock');
  const stale=spawnSync(process.execPath,[launcher],{env,encoding:'utf8',windowsHide:true,timeout:5000});assert.notEqual(stale.status,0);assert.match(stale.stderr,/setup.lock/);
 } finally {
  if(child&&child.exitCode===null&&child.signalCode===null){child.kill();throw Error('owned test launcher did not exit; retaining directory');}
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-launch-lock-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
