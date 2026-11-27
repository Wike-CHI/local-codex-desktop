'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {runtimeRoot}=require('../src/runtime-paths.cjs');
test('setup pip failure leaves no completion marker and launch refuses partial install',{timeout:30000},()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-setup-fail-')),project=path.join(root,'项目'),bin=path.join(root,'bin'),local=path.join(root,'local');
 for(const dir of [project,bin,local])fs.mkdirSync(dir);
 const source=path.resolve(__dirname,'..'),system=process.env.SystemRoot||process.env.SYSTEMROOT,system32=path.join(system,'System32');
 try{
  fs.mkdirSync(path.join(project,'src'));for(const f of ['runtime-paths.cjs','install-marker.cjs','launch.cjs'])fs.copyFileSync(path.join(source,'src',f),path.join(project,'src',f));
  fs.copyFileSync(path.join(source,'setup.ps1'),path.join(project,'setup.ps1'));fs.copyFileSync(path.join(source,'package-lock.json'),path.join(project,'package-lock.json'));
  fs.mkdirSync(path.join(project,'vendor','max-agent'),{recursive:true});fs.writeFileSync(path.join(project,'vendor','max-agent','desktop-requirements.lock'),'not used');
  fs.writeFileSync(path.join(bin,'npm.cmd'),'@echo off\r\nmkdir "node_modules\\electron\\dist"\r\necho fake>"node_modules\\electron\\dist\\electron.exe"\r\necho fake>"node_modules\\electron\\dist\\icudtl.dat"\r\nexit /b 0\r\n');
  fs.writeFileSync(path.join(bin,'py.cmd'),'@echo off\r\nif "%2"=="-c" exit /b 0\r\nmkdir "%~4\\Scripts"\r\ncopy /y "%TEST_NODE%" "%~4\\Scripts\\python.exe" >nul\r\nexit /b 0\r\n');
  const env={OS:'Windows_NT',SystemRoot:system,WINDIR:system,LOCALAPPDATA:local,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[bin,path.dirname(process.execPath),system32,system].join(';'),TEST_NODE:process.execPath};
  const ps=path.join(system32,'WindowsPowerShell','v1.0','powershell.exe'),result=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(project,'setup.ps1')],{cwd:project,env,encoding:'utf8',windowsHide:true,timeout:25000});
  assert.notEqual(result.status,0);assert.match(result.stderr,/Installing the locked Python dependencies failed/);
  const rt=runtimeRoot(project,local);assert.equal(fs.existsSync(path.join(rt,'installation-complete.json')),false);assert.equal(fs.existsSync(path.join(rt,'setup.lock')),false);
  const start=spawnSync(process.execPath,[path.join(project,'src','launch.cjs')],{cwd:project,env,encoding:'utf8',windowsHide:true,timeout:5000});assert.notEqual(start.status,0);assert.match(start.stderr,/未安装完整/);
 }finally{
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-setup-fail-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
