'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const crypto=require('node:crypto');

// Must be started before launching the SDK. The watcher is created before the
// owner joins the job, so its handle remains alive independently of the owner.
let shared;
function protectProcessTree(options={}){if(shared)return shared;shared=createProtection(options);return shared;}
function createProtection({timeoutMs=20000,spawnImpl=spawn}={}){
 if(process.platform!=='win32')return Promise.reject(new Error('进程隔离仅支持 Windows'));
 const root=process.env.SystemRoot||process.env.SYSTEMROOT;if(!root)return Promise.reject(new Error('无法定位系统 PowerShell'));
 const exe=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const nonce=crypto.randomBytes(16).toString('hex');
 const child=spawnImpl(exe,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'process-job-watchdog.ps1'),'-OwnerPid',String(process.pid),'-Nonce',nonce],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 return new Promise((resolve,reject)=>{
  let done=false,stdout='';const timer=setTimeout(()=>finish(new Error('进程隔离启动超时；未启动 SDK，请重启应用后再试'),true),timeoutMs);
  function finish(error,uncertain=false){if(done)return;done=true;clearTimeout(timer);if(error){if(uncertain){child.unref?.();child.stdout.unref?.();child.stderr.unref?.();child.stdout.resume();child.stderr.resume();}reject(error);}else{child.stdout.resume();child.stderr.resume();resolve({watchdog:child});}}
  child.on('error',()=>finish(new Error('无法启动进程隔离服务')));
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{stdout=(stdout+chunk).slice(-4096);if(stdout.split(/\r?\n/).includes(`READY ${nonce}`))finish();});
  child.stderr.on('data',()=>{});
  child.on('exit',code=>{if(!done)finish(new Error(`进程隔离不可用（${code}）；请检查 PowerShell 执行策略及 Windows 作业权限，然后重启应用`));});
 });
}
module.exports={protectProcessTree};
