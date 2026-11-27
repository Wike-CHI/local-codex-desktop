'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const path=require('node:path');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {createWorkspaceTerminal,MAX_OUTPUT}=require('../src/workspace-terminal.cjs');

test('user command runs in its workspace and streams bounded output', {timeout:30000},async()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-terminal-'));const terminal=createWorkspaceTerminal();const events=[];
 try{await new Promise((resolve,reject)=>{const command=process.platform==='win32'?"Write-Output 'MARKER'; [Console]::Out.Write(('x' * 300000))":"printf MARKER; head -c 300000 /dev/zero | tr '\\0' x";terminal.start({id:'run-1',cwd,command,emit:e=>{events.push(e);if(e.type==='done')resolve();}});setTimeout(()=>reject(Error('timeout')),25000).unref();});
  assert.ok(events.some(e=>e.type==='output'&&e.text.includes('MARKER')));assert.ok(events.some(e=>e.type==='truncated'));assert.equal(events.at(-1).type,'done');assert.equal(events.at(-1).exitCode,0);assert.ok(events.filter(e=>e.type==='output').reduce((n,e)=>n+Buffer.byteLength(e.text),0)<=MAX_OUTPUT+4);
 } finally{terminal.close();fs.rmSync(cwd,{recursive:true,force:true});}
});

test('cancel is scoped to active id and concurrent runs are rejected', {timeout:30000},async()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-terminal-'));const terminal=createWorkspaceTerminal();const unrelated=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore',windowsHide:true});
 try{await new Promise((resolve,reject)=>{const command=process.platform==='win32'?'Start-Sleep -Seconds 30':'sleep 30';terminal.start({id:'first',cwd,command,emit:e=>{if(e.type==='done'){assert.equal(e.cancelled,true);resolve();}}});assert.throws(()=>terminal.start({id:'second',cwd,command,emit:()=>{}}),/已有命令/);assert.equal(terminal.cancel('other'),false);assert.equal(terminal.cancel('first'),true);setTimeout(()=>reject(Error('cancel timeout')),25000).unref();});assert.equal(terminal.isRunning(),false);assert.equal(unrelated.exitCode,null);
 } finally{terminal.close();unrelated.kill();fs.rmSync(cwd,{recursive:true,force:true});}
});

test('Unicode and quoted commands are sent on stdin and use the selected working directory', {timeout:30000},async()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-terminal-'));const terminal=createWorkspaceTerminal();let output='';
 try{await new Promise((resolve,reject)=>{const command=process.platform==='win32'?"Write-Output '中文 quoted'; (Get-Location).Path":"printf '中文 quoted\\n'; pwd";terminal.start({id:'utf8',cwd,command,emit:e=>{if(e.type==='output')output+=e.text;if(e.type==='done')resolve();}});setTimeout(()=>reject(Error('timeout')),25000).unref();});assert.match(output,/中文 quoted/);assert.ok(output.toLowerCase().includes(fs.realpathSync(cwd).toLowerCase()));}
 finally{terminal.close();fs.rmSync(cwd,{recursive:true,force:true});}
});

test('native failure, script failure, and a later success have accurate exit codes', {timeout:30000}, async()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-terminal-'));const terminal=createWorkspaceTerminal();
 const run=command=>new Promise((resolve,reject)=>{terminal.start({id:crypto.randomUUID(),cwd,command,emit:e=>{if(e.type==='done')resolve(e.exitCode);}});setTimeout(()=>reject(Error('timeout')),25000).unref();});
 try{if(process.platform==='win32'){assert.equal(await run('cmd /c exit 7'),7);assert.notEqual(await run("throw 'synthetic failure'"),0);assert.equal(await run("cmd /c exit 7; Write-Output 'success'"),0);}else{assert.equal(await run('exit 7'),7);assert.equal(await run('false; printf ok'),0);}}
 finally{terminal.close();fs.rmSync(cwd,{recursive:true,force:true});}
});

test('only allowed timeout choices are accepted; zero installs no timer and remains cancellable',()=>{
 const delays=[],callbacks=[];let child;
 const fakeSpawn=()=>{child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.exitCode=null;child.kill=()=>{child.exitCode=1;child.emit('close',1,null);};return child;};
 const terminal=createWorkspaceTerminal({spawnImpl:fakeSpawn,setTimeoutImpl:(fn,ms)=>{delays.push(ms);callbacks.push(fn);return {unref(){}};},clearTimeoutImpl:()=>{}});
 for(const timeoutMs of [123,-1,null,NaN,'300000'])assert.throws(()=>terminal.start({id:'bad',cwd:process.cwd(),command:'test',timeoutMs,emit:()=>{}}),/超时设置无效/);
 for(const value of [300000,1800000,7200000,0]){const result=terminal.start({id:'run',cwd:process.cwd(),command:'test',timeoutMs:value,emit:()=>{}});assert.equal(result.timeoutMs,value);assert.equal(terminal.cancel('run'),true);}
 const events=[];assert.equal(terminal.start({id:'default',cwd:process.cwd(),command:'test',emit:e=>events.push(e)}).timeoutMs,300000);callbacks.at(-1)();
 assert.ok(events.some(e=>e.type==='timeout'));assert.ok(events.some(e=>e.type==='done'&&e.cancelled));
 assert.deepEqual(delays,[300000,1800000,7200000,300000]);
});
