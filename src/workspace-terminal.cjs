'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const {StringDecoder}=require('node:string_decoder');
const MAX_OUTPUT=256*1024, MAX_COMMAND=8192, TIMEOUT_MS=5*60*1000;
const ALLOWED_TIMEOUTS=Object.freeze([0,TIMEOUT_MS,30*60*1000,2*60*60*1000]);

// A user-directed command runner, not a pseudo-terminal: one command per run.
function createWorkspaceTerminal({spawnImpl=spawn, platform=process.platform, env=process.env,setTimeoutImpl=setTimeout,clearTimeoutImpl=clearTimeout}={}) {
 let running=null;
 function cancel(id){
  const run=running;if(!run||run.id!==id||run.stopping||run.child.exitCode!==null)return false;
  run.stopping=true;
  // Terminate only the process represented by this child handle. Descendants
  // may outlive cancellation; the app-wide Windows job handles owner exit.
  try{run.child.kill();}catch{}
  return true;
 }
 function start({id,cwd,command,emit,timeoutMs=TIMEOUT_MS}){
  if(running)throw Error('已有命令正在运行，请先停止或等待完成');
  if(!ALLOWED_TIMEOUTS.includes(timeoutMs))throw Error('命令超时设置无效');
  if(typeof id!=='string'||!/^[\w-]{1,100}$/.test(id)||typeof cwd!=='string'||!path.isAbsolute(cwd)||typeof command!=='string'||!command.trim()||command.length>MAX_COMMAND||command.includes('\0')||typeof emit!=='function')throw Error('命令或工作目录无效');
  const root=env.SystemRoot||env.SYSTEMROOT;
  if(platform==='win32'&&!root)throw Error('无法定位系统 PowerShell');
  const exe=platform==='win32'?path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'):'/bin/sh';
  const script='[Console]::InputEncoding = [Text.UTF8Encoding]::new(); [Console]::OutputEncoding = [Text.UTF8Encoding]::new(); $s = [Console]::In.ReadToEnd(); $global:LASTEXITCODE = 0; $global:__workspaceCommandOk = $true; try { & ([scriptblock]::Create($s + "`n;`$global:__workspaceCommandOk = `$?")) } catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }; if (-not $global:__workspaceCommandOk) { if ($global:LASTEXITCODE -ne 0) { exit $global:LASTEXITCODE }; exit 1 }; exit 0';
  const args=platform==='win32'?['-NoLogo','-NoProfile','-NonInteractive','-Command',script]:['-s'];
  const child=spawnImpl(exe,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{});child.stdin.end(command);
  const run={id,child,stopping:false},decoder={stdout:new StringDecoder('utf8'),stderr:new StringDecoder('utf8')};running=run;
  let used=0,truncated=false,done=false;
  const send=(type,extra={})=>{try{emit({requestId:id,type,...extra});}catch{}};
  for(const name of ['stdout','stderr'])child[name].on('data',chunk=>{
   const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);const keep=Math.min(buf.length,Math.max(0,MAX_OUTPUT-used));used+=keep;
   if(keep){const text=decoder[name].write(buf.subarray(0,keep));if(text)send('output',{stream:name,text});}
   if(keep<buf.length&&!truncated){truncated=true;send('truncated');}
  });
  const timer=timeoutMs===0?null:setTimeoutImpl(()=>{send('timeout');cancel(id);},timeoutMs);timer?.unref?.();
  const finish=(code,signal,error)=>{if(done)return;done=true;if(timer!==null)clearTimeoutImpl(timer);for(const name of ['stdout','stderr']){const text=decoder[name].end();if(text)send('output',{stream:name,text});}if(running===run)running=null;send('done',{exitCode:Number.isInteger(code)?code:null,signal:signal||null,cancelled:run.stopping,truncated,...(error?{error:'无法启动命令'}:{})});};
  child.once('error',error=>finish(null,null,error));child.once('close',(code,signal)=>finish(code,signal));
  return {requestId:id,timeoutMs};
 }
 return {start,cancel,close(){if(running)cancel(running.id);},isRunning(){return !!running;}};
}
module.exports={createWorkspaceTerminal,MAX_OUTPUT,MAX_COMMAND,ALLOWED_TIMEOUTS};
