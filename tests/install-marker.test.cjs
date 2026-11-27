'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const marker=require('../src/install-marker.cjs'),runtime=require('../src/runtime-paths.cjs');
test('marker rejects incomplete setup, partial marker and replaced installation directories',()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-marker-')),project=path.join(root,'İ 空 project'),local=path.join(root,'local'),old=process.env.LOCALAPPDATA;
 fs.mkdirSync(project);fs.mkdirSync(local);process.env.LOCALAPPDATA=local;
 try{
  fs.writeFileSync(path.join(project,'package-lock.json'),'{}');fs.mkdirSync(path.join(project,'node_modules'));
  fs.mkdirSync(path.join(project,'src'));for(const name of ['launch.cjs','runtime-paths.cjs','install-marker.cjs'])fs.copyFileSync(path.join(__dirname,'../src',name),path.join(project,'src',name));
  const vendor=path.join(project,'vendor','max-agent');fs.mkdirSync(vendor,{recursive:true});const pythonLock=path.join(vendor,'desktop-requirements.lock');fs.writeFileSync(pythonLock,'fixture');
  assert.equal(marker.verify(project),false);assert.throws(()=>marker.write(project));assert.equal(fs.existsSync(marker.markerPath(project)),false,'failed installation must not create marker');
  const electron=runtime.electronPath(project),python=runtime.maxPythonPath(project);fs.mkdirSync(path.dirname(electron),{recursive:true});fs.mkdirSync(path.dirname(python),{recursive:true});fs.writeFileSync(electron,'binary');fs.writeFileSync(path.join(path.dirname(electron),'icudtl.dat'),'icu');fs.writeFileSync(python,'python');
  fs.writeFileSync(marker.markerPath(project),'{');assert.equal(marker.verify(project),false);fs.unlinkSync(marker.markerPath(project));
  marker.write(project);assert.equal(marker.verify(project),true);assert.throws(()=>marker.write(project),'must not replace an existing marker');
  const system=process.env.SystemRoot||process.env.SYSTEMROOT,env={SystemRoot:system,WINDIR:system,LOCALAPPDATA:local,PATH:path.join(system,'System32')};
  const refused=()=>{const r=spawnSync(process.execPath,[path.join(project,'src','launch.cjs')],{env,cwd:project,encoding:'utf8',windowsHide:true,timeout:5000});assert.notEqual(r.status,0);assert.match(r.stderr,/未安装完整/);};
  fs.writeFileSync(pythonLock,'changed');assert.equal(marker.verify(project),false,'Python dependency lock changes must invalidate marker');refused();fs.writeFileSync(pythonLock,'fixture');assert.equal(marker.verify(project),true);
  fs.writeFileSync(path.join(project,'package-lock.json'),'changed');assert.equal(marker.verify(project),false,'npm lock changes must invalidate marker');refused();fs.writeFileSync(path.join(project,'package-lock.json'),'{}');assert.equal(marker.verify(project),true);
  const modules=path.join(project,'node_modules');fs.renameSync(modules,path.join(project,'old-modules'));fs.mkdirSync(modules);assert.equal(marker.verify(project),false,'replaced directory must invalidate marker');
 }finally{
  if(old===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=old;
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-marker-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
