'use strict';
const {spawn}=require('node:child_process');const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {CheckpointStore}=require('../src/checkpoint-store.cjs');const {runControlled}=require('../src/checkpoint-recovery.cjs');
const never=()=>new Promise(()=>{setInterval(()=>{},1000);});
async function child(dir,mode){
 const store=new CheckpointStore(dir),counter=path.join(dir,'effects.json');
 const increment=id=>{const c=JSON.parse(fs.readFileSync(counter,'utf8'));c[id]++;fs.writeFileSync(counter,JSON.stringify(c));};
 const steps=['first','second'].map(id=>({id,signature:`${id}-v1`,run:async()=>{increment(id);if(mode==='inflight'&&id==='first'){process.stdout.write('INFLIGHT\n');await never();}return {value:id};},apply:(session,output)=>{session.messages.push(output.value);return session;}}));
 try{const result=await runControlled({store,sessionId:'session',initialSession:{id:'session',messages:[]},steps,onCommitted:async({stepId})=>{if(mode==='kill'&&stepId==='first'){process.stdout.write('READY\n');await never();}}});process.stdout.write(`DONE ${JSON.stringify({messages:result.session.messages,status:result.checkpoint.status})}\n`);}catch(error){if(mode==='resume-unknown'&&/结果未知/.test(error.message))process.stdout.write('BLOCKED unknown outcome\n');else throw error;}finally{store.close();}
}
function launch(dir,mode){const cp=spawn(process.execPath,['--no-warnings',__filename,'--child',dir,mode],{stdio:['ignore','pipe','pipe'],windowsHide:true});let stdout='',stderr='';cp.stdout.setEncoding('utf8');cp.stderr.setEncoding('utf8');cp.stdout.on('data',s=>stdout+=s);cp.stderr.on('data',s=>stderr+=s);return {cp,read:()=>stdout,stderr:()=>stderr};}
async function until(p,word){for(let i=0;i<300&&!p.read().includes(word);i++){if(p.cp.exitCode!==null)throw Error(`child exited: ${p.stderr()}`);await new Promise(r=>setTimeout(r,20));}if(!p.read().includes(word))throw Error(`timeout waiting for ${word}: ${p.stderr()}`);}
function exited(p){return new Promise((resolve,reject)=>{if(p.cp.exitCode!==null)return resolve(p.cp.exitCode);p.cp.once('error',reject);p.cp.once('exit',code=>resolve(code));});}
async function run(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex-checkpoint-crash-'));let live=[];
 try{
  fs.writeFileSync(path.join(dir,'effects.json'),JSON.stringify({first:0,second:0}));let p=launch(dir,'kill');live.push(p);await until(p,'READY');const end=exited(p);assert.equal(p.cp.kill('SIGKILL'),true);await end;
  let db=new CheckpointStore(dir);let snap=db.load('session');assert.deepEqual(snap.session.messages,['first']);assert.equal(snap.checkpoint.steps.first.status,'completed');assert.equal(snap.checkpoint.steps.second,undefined);db.close();console.log('PASS: process killed after first committed action; session and checkpoint agree');
  p=launch(dir,'resume');live.push(p);await until(p,'DONE ');assert.equal(await exited(p),0);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'effects.json'))),{first:1,second:1});db=new CheckpointStore(dir);snap=db.load('session');assert.deepEqual(snap.session.messages,['first','second']);assert.equal(snap.checkpoint.status,'completed');db.close();console.log('PASS: restart skipped completed action and finished remaining action exactly once');
  const other=path.join(dir,'unknown');fs.mkdirSync(other);fs.writeFileSync(path.join(other,'effects.json'),JSON.stringify({first:0,second:0}));p=launch(other,'inflight');live.push(p);await until(p,'INFLIGHT');const killed=exited(p);assert.equal(p.cp.kill('SIGKILL'),true);await killed;p=launch(other,'resume-unknown');live.push(p);await until(p,'BLOCKED ');assert.equal(await exited(p),0);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(other,'effects.json'))),{first:1,second:0});console.log('PASS: unknown in-flight side effect was blocked without replay');
  console.log('PASS: controlled checkpoint crash/restart integration');
 }finally{for(const p of live)if(p.cp.exitCode===null)p.cp.kill();try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
}
if(process.argv[2]==='--child')child(process.argv[3],process.argv[4]).catch(e=>{console.error(e);process.exitCode=1;});else run().catch(e=>{console.error(e);process.exitCode=1;});
