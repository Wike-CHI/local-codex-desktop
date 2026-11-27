'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../../src/store.cjs');
const {sendA2aSession}=require('../../src/a2a-session-service.cjs');
let uncaught=false;process.on('uncaughtException',()=>{uncaught=true;process.exitCode=91;});
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-preview-child-'));let store;
 try{
  store=new Store(root);const session=store.create();store.update(session.id,s=>{s.engine='a2a';s.a2aBinding={id:'agent',revision:'v1'};});
  let calls=0,aborted=false;
  const transport={async *stream({signal}){yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'hello'}]}}};await new Promise((_,reject)=>{if(signal.aborted){aborted=true;return reject(Error('aborted'));}signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true});});}};
  let failure;try{await sendA2aSession({store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:session.id,text:'question',transportFactory:()=>transport,emit:event=>{calls++;if(event.type==='replace'&&event.text==='hello')throw Error('synthetic emit failure');}});}catch(error){failure=error;}
  const after=calls;await new Promise(resolve=>setTimeout(resolve,50));
  const result={code:failure?.code,message:failure?.message,phase:store.getCheckpoint(session.id).phase,aborted,uncaught,late:calls-after};
  process.stdout.write(JSON.stringify(result));
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
})().catch(()=>{process.exitCode=92;});
