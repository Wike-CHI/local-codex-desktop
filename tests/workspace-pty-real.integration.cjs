'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const path=require('node:path');
const {createWorkspacePty}=require('../src/workspace-pty.cjs');

test('real ConPTY retains shell state across commands and exits', {timeout:20000}, async()=>{
 const owner={windowId:1,sessionId:'real-test'},events=[];
 const service=createWorkspacePty();
 let ended;
 const exit=new Promise(resolve=>{ended=resolve;});
 const {id}=service.start({owner,cwd:process.cwd(),cols:80,rows:24,emit:event=>{events.push(event);if(event.type==='exit')ended(event);}});
 try {
  service.write({owner,id,data:'$ptyProof = 4242\r'});
  service.resize({owner,id,cols:100,rows:30});
  service.write({owner,id,data:"Write-Output (('PTY_'+'STATE=') + $ptyProof)\r"});
  const deadline=Date.now()+12000;
  while(Date.now()<deadline&&!events.some(x=>x.type==='data'&&x.data.includes('PTY_STATE=4242')))await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(events.some(x=>x.type==='data'&&x.data.includes('PTY_STATE=4242')),'did not observe command output');
  service.write({owner,id,data:'exit\r'});
  assert.equal((await Promise.race([exit,new Promise((_,reject)=>setTimeout(()=>reject(Error('terminal did not exit')),5000))])).exitCode,0);
 } finally { service.close(); }
});

test('real ConPTY stop ends its helper', {timeout:15000}, async()=>{
 const owner={windowId:2,sessionId:'stop-test'},events=[];
 const service=createWorkspacePty();
 let onStart,onExit;
 const started=new Promise(resolve=>{onStart=resolve;});
 const exited=new Promise(resolve=>{onExit=resolve;});
 const {id}=service.start({owner,cwd:process.cwd(),cols:80,rows:24,emit:event=>{events.push(event);if(event.type==='started')onStart();if(event.type==='exit')onExit();}});
 try {
  await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('terminal did not start')),5000))]);
  assert.equal(service.stop({owner,id}),true);
  await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>reject(Error('helper did not exit')),8000))]);
  assert.ok(!events.some(event=>event.type==='error'),JSON.stringify(events));
 } finally {service.close();}
});

test('a helper exits when its parent disconnects', {timeout:15000}, async()=>{
 const child=fork(path.resolve('src/workspace-pty-helper.cjs'),[],{stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
 let onStart,onExit;
 const started=new Promise(resolve=>{onStart=resolve;});
 const exited=new Promise(resolve=>{onExit=resolve;});
 child.on('message',message=>{if(message.type==='started')onStart();});
 child.on('exit',(code,signal)=>onExit({code,signal}));
 try {
  const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  child.send({type:'start',exe,cwd:process.cwd(),cols:80,rows:24});
  await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('helper did not start')),5000))]);
  child.disconnect();
  const result=await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>reject(Error('helper did not exit')),8000))]);
  assert.equal(result.code,1);
 } finally {if(child.exitCode===null)child.kill();}
});

test('large output and its tail arrive before the exit event', {timeout:20000}, async()=>{
 const owner={windowId:3,sessionId:'tail-test'},events=[];
 const service=createWorkspacePty();let onExit;
 const exited=new Promise(resolve=>{onExit=resolve;});
 const {id}=service.start({owner,cwd:process.cwd(),cols:80,rows:24,emit:event=>{events.push(event);if(event.type==='exit')onExit();}});
 try {
  service.write({owner,id,data:"[Console]::Write(('x' * 524288) + ('PTY_'+'TAIL_DONE')); exit\r"});
  await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>reject(Error('helper did not exit')),12000))]);
  const text=events.filter(e=>e.type==='data').map(e=>e.data).join('');
  assert.ok(text.includes('PTY_TAIL_DONE'),'tail marker missing');
  assert.ok((text.match(/x/g)||[]).length>=524288,'output truncated');
  assert.equal(events.at(-1).type,'exit');
  assert.ok(!events.some(event=>event.type==='error'),JSON.stringify(events.filter(e=>e.type==='error')));
 } finally {service.close();}
});
