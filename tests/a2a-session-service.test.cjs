'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {sendA2aSession,bindA2aSession,assertA2aSessionSafe,isA2aSessionUncertain}=require('../src/a2a-session-service.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
const {spawnSync}=require('node:child_process');
function fixture(transport,bearer=''){
 let session={id:'s',engine:'a2a',a2aBinding:{id:'agent',revision:'v1'},messages:[]},cp=null,revision='v1';
 const store={get:()=>structuredClone(session),getCheckpoint:()=>structuredClone(cp),updateWithCheckpoint(_id,fn){const s=structuredClone(session),c=structuredClone(cp),next=fn(s,c);session=s;if(next!==undefined)cp=next;}};
 const config={resolve(id,version){if(id!=='agent'||version!==revision)throw Error('配置已改变');return {url:'http://127.0.0.1/',bearer};}};
 return {store,config,transportFactory:()=>transport,session:()=>session,checkpoint:()=>cp,change:()=>{revision='v2';}};
}
test('A2A session commits message and terminal state and displays streamed text',async()=>{
 const f=fixture({async *stream(){yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'hello'}]};}}),events=[];
 await sendA2aSession({...f,sessionId:'s',text:'question',emit:e=>events.push(e)});
 assert.deepEqual(f.session().messages.map(x=>x.content),['question','hello']);assert.equal(f.checkpoint().phase,'completed');assert.equal(events.filter(x=>x.type==='replace').at(-1).text,'hello');
});
test('configuration changes invalidate events and unknown turn cannot repeat',async()=>{
 let f;f=fixture({async *stream(){f.change();yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'bad'}]};}});
 await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'question'}),{code:'A2A_OUTCOME_UNKNOWN'});
 assert.equal(f.checkpoint().phase,'unknown');assert.equal(f.session().messages.length,1);
 await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'repeat'}),/结果未知/);
});
test('authenticated output is buffered and the known key is removed before storage',async()=>{
 const key='synthetic-key',events=[],f=fixture({async *stream(){yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:key}]};}},key);
 await sendA2aSession({...f,sessionId:'s',text:'hello',emit:e=>events.push(e)});
 assert.equal(f.session().messages[1].content,'[已隐藏]');assert.ok(!JSON.stringify(events).includes(key));
});
test('SQLite session and checkpoint survive process-style reopen without repeating an uncertain request',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-session-store-'));let store;
 try{
  store=new Store(dir);const session=store.create();store.update(session.id,s=>{s.engine='a2a';s.a2aBinding={id:'agent',revision:'v1'};});
  const config={resolve:()=>({url:'http://127.0.0.1/',bearer:''})};
  await assert.rejects(()=>sendA2aSession({store,config,sessionId:session.id,text:'once',transportFactory:()=>({async *stream(){throw Error('connection lost');}})}),{code:'A2A_OUTCOME_UNKNOWN'});
  store.close();store=new Store(dir);assert.equal(store.getCheckpoint(session.id).phase,'unknown');assert.deepEqual(store.get(session.id).messages.map(x=>x.content),['once']);
  await assert.rejects(()=>sendA2aSession({store,config,sessionId:session.id,text:'again'}),/结果未知/);
 }finally{store?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('binding accepts an empty session and cannot replace a previous session binding',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-bind-'));let store;
 try{store=new Store(dir);const session=store.create(),config={resolve:(id,revision)=>{if(id!=='agent'||revision!=='v1')throw Error('配置已更改');}};
  assert.throws(()=>bindA2aSession({store,config,sessionId:session.id,id:'agent',revision:'v2'}),/配置已更改/);
  bindA2aSession({store,config,sessionId:session.id,id:'agent',revision:'v1'});assert.equal(store.get(session.id).engine,'a2a');
  assert.throws(()=>bindA2aSession({store,config,sessionId:session.id,id:'agent',revision:'v1'}),/空白会话/);
 }finally{store?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('artifact updates replace or append by artifact ID and preserve other messages',async()=>{
 const taskId='task',contextId='ctx',artifact=(id,append,parts)=>({kind:'artifact-update',taskId,contextId,append,artifact:{artifactId:id,parts:parts.map(text=>({kind:'text',text}))}});
 const f=fixture({async *stream(){
  yield {kind:'status-update',taskId,contextId,final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m1',parts:[{kind:'text',text:'status: '}]}}};
  yield artifact('one',false,['old']);yield artifact('two',false,['second']);yield artifact('one',false,['new',' text']);yield artifact('one',true,['!']);
  yield {kind:'status-update',taskId,contextId,final:true,status:{state:'completed'}};
 }}),events=[];
 await sendA2aSession({...f,sessionId:'s',text:'question',emit:event=>events.push(event)});
 assert.equal(f.session().messages[1].content,'status: new text!second');
 assert.equal(events.filter(event=>event.type==='replace').at(-1).text,'status: new text!second');
});
test('task artifact snapshot removes absent artifacts and clears empty ones',async()=>{
 const taskId='t',contextId='c';const f=fixture({async *stream(){
  yield {kind:'artifact-update',taskId,contextId,artifact:{artifactId:'one',parts:[{kind:'text',text:'old one'}]}};
  yield {kind:'artifact-update',taskId,contextId,artifact:{artifactId:'two',parts:[{kind:'text',text:'old two'}]}};
  yield {kind:'task',id:taskId,contextId,status:{state:'completed'},artifacts:[{artifactId:'one',parts:[]}]};
 }});
 await sendA2aSession({...f,sessionId:'s',text:'question'});
 assert.deepEqual(f.session().messages.map(message=>message.content),['question']);assert.equal(f.checkpoint().phase,'completed');
});
test('oversized append leaves the last bounded artifact snapshot in the unknown checkpoint',async()=>{
 const taskId='t',contextId='c',events=[];
 const f=fixture({async *stream(){
  const artifact=(text,append)=>({kind:'artifact-update',taskId,contextId,append,artifact:{artifactId:'a',parts:[{kind:'text',text}]}});
  yield artifact('x'.repeat(800000),false);yield artifact('y'.repeat(800000),false);yield artifact('z'.repeat(300000),true);
 }});
 await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'question',emit:event=>events.push(event)}),{code:'A2A_OUTCOME_UNKNOWN'});
 assert.equal(f.checkpoint().phase,'unknown');assert.equal(f.session().messages[1].content,'y'.repeat(800000));
 assert.equal(events.filter(event=>event.type==='replace').at(-1).text,'y'.repeat(800000));
});
test('remote context and task identifiers containing bearer never persist or escape in events or errors',async()=>{
 const key='synthetic-key',events=[];
 for(const field of ['contextId','taskId']){
  const f=fixture({async *stream(){const ids={contextId:'ctx',taskId:'task',[field]:'prefix-'+key};yield {kind:'status-update',...ids,final:true,status:{state:'completed',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'reply'}]}}};}},key);
  let failure;try{await sendA2aSession({...f,sessionId:'s',text:'question',emit:event=>events.push(event)});}catch(error){failure=error;}
  assert.equal(failure?.code,'A2A_OUTCOME_UNKNOWN');assert.equal(f.checkpoint().phase,'unknown');
  assert.ok(!JSON.stringify({session:f.session(),checkpoint:f.checkpoint(),events,error:String(failure)}).includes(key));
 }
});
test('repeated message snapshots replace by ID without duplicating final response',async()=>{
 const taskId='task',contextId='ctx',message=text=>({kind:'message',role:'agent',messageId:'same',parts:[{kind:'text',text}]});
 const f=fixture({async *stream(){
  yield {kind:'status-update',taskId,contextId,final:false,status:{state:'working',message:message('old')}};
  yield {kind:'status-update',taskId,contextId,final:false,status:{state:'working',message:message('new')}};
  yield {kind:'status-update',taskId,contextId,final:true,status:{state:'completed',message:message('new')}};
 }});
 await sendA2aSession({...f,sessionId:'s',text:'question'});
 assert.equal(f.session().messages[1].content,'new');
});
test('redacting a short key does not make the stored message exceed its bound',async()=>{
 const f=fixture({async *stream(){yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'a'.repeat(300000)}]};}},'a');
 await sendA2aSession({...f,sessionId:'s',text:'question'});
 assert.ok(f.session().messages[1].content.length<=1000000);assert.ok(!f.session().messages[1].content.includes('a'));
});
test('many short or empty messages are bounded and preserve the accepted snapshot',async()=>{
 for(const text of ['x','']){
  const events=[],f=fixture({async *stream(){for(let i=0;i<600;i++)yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:`m${i}`,parts:text?[{kind:'text',text}]:[]}}};}});
  await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'question',emit:event=>events.push(event)}),{code:'A2A_OUTCOME_UNKNOWN'});
  assert.equal(f.checkpoint().phase,'unknown');assert.equal(f.session().messages[1]?.content||'',text.repeat(512));
  assert.equal(events.filter(event=>event.type==='replace').at(-1).text,text.repeat(512));
 }
});
test('large synchronous message streams yield to cancellation before processing all events',async()=>{
 const controller=new AbortController();let produced=0;
 const f=fixture({async *stream(){for(let i=0;i<20000;i++){produced++;yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'same',parts:[{kind:'text',text:'x'}]}}};}}});
 setImmediate(()=>controller.abort());
 await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'question',signal:controller.signal}),{code:'A2A_OUTCOME_UNKNOWN'});
 assert.ok(produced<20000);assert.equal(f.checkpoint().phase,'unknown');assert.ok((f.session().messages[1]?.content||'').length<=1000000);
});
test('trailing stream text is displayed while the remote stream is paused',async()=>{
 let resume;const gate=new Promise(resolve=>{resume=resolve;}),events=[];
 const f=fixture({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'hello'}]}}};await gate;yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:'completed'}};}});
 const pending=sendA2aSession({...f,sessionId:'s',text:'question',emit:e=>events.push(e)});
 try{await new Promise(resolve=>setTimeout(resolve,60));assert.equal(events.filter(e=>e.type==='replace').at(-1)?.text,'hello');}finally{resume();await pending;}
});
test('cancellation suppresses pending trailing preview',async()=>{
 const controller=new AbortController(),events=[];let ready;
 const f=fixture({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'hello'}]}}};ready();await new Promise((_,reject)=>controller.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));}});
 const started=new Promise(resolve=>{ready=resolve;});const pending=sendA2aSession({...f,sessionId:'s',text:'question',signal:controller.signal,emit:e=>events.push(e)});await started;controller.abort();await assert.rejects(pending,{code:'A2A_OUTCOME_UNKNOWN'});const n=events.length;await new Promise(resolve=>setTimeout(resolve,40));assert.equal(events.length,n);assert.ok(!events.some(e=>e.type==='replace'&&e.text==='hello'));
});
test('prepared draft transitions atomically and is removed only on success',async()=>{
 for(const success of [true,false]){
  const draft={id:'d',kind:'text',text:' question ',attachments:[],status:'safe'},events=[];
  const f=fixture({async *stream(){if(!success)throw Error('lost');yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}});
  f.store.updateWithCheckpoint('s',s=>{s.prestartDrafts=[draft];});
  const run=()=>sendA2aSession({...f,sessionId:'s',text:'question',preparedDraft:{draftId:'d',snapshot:JSON.stringify(draft)},emit:e=>events.push(e)});
  if(success)await run();else await assert.rejects(run,{code:'A2A_OUTCOME_UNKNOWN'});
  assert.equal(f.checkpoint().phase,success?'completed':'unknown');assert.equal(f.session().prestartDrafts.length,success?0:1);
  if(!success)assert.equal(f.session().prestartDrafts[0].status,'uncertain');
  assert.equal(events.some(e=>e.type==='prestart-verified'),success);
 }
});
test('changed prepared draft is rejected without recording a user message',async()=>{
 const draft={id:'d',kind:'text',text:'question',attachments:[],status:'safe'},f=fixture({async *stream(){}});
 f.store.updateWithCheckpoint('s',s=>{s.prestartDrafts=[draft];});
 await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'question',preparedDraft:{draftId:'d',snapshot:'{}'}}),/草稿已变更/);
 assert.equal(f.session().messages.length,0);assert.equal(f.checkpoint(),null);
});
test('pre-dispatch invalidation restores the prepared draft and previous checkpoint',async()=>{
 const draft={id:'d',kind:'text',text:'question',attachments:[],status:'safe'},events=[];let calls=0;
 const f=fixture({async *stream(){throw Error('must not dispatch');}});
 f.store.updateWithCheckpoint('s',s=>{s.prestartDrafts=[draft];});
 f.config.resolve=()=>{if(++calls>1){const e=Error('配置已更改');e.code='A2A_CONNECTION_CHANGED';throw e;}return {url:'http://127.0.0.1/',bearer:''};};
 await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'question',preparedDraft:{draftId:'d',snapshot:JSON.stringify(draft)},emit:e=>events.push(e)}),{code:'A2A_CONNECTION_CHANGED'});
 assert.equal(f.checkpoint(),null);assert.deepEqual(f.session().messages,[]);assert.deepEqual(f.session().prestartDrafts,[draft]);assert.ok(events.some(e=>e.type==='prestart-rollback'));
});
test('failed rollback or uncertain checkpoint write never reports a safe connection change',async()=>{
 for(const fault of ['missing','changed','write-failure']){
  const draft={id:'d',kind:'text',text:'question',attachments:[],status:'safe'},f=fixture({async *stream(){throw Error('must not dispatch');}});let resolves=0;
  f.store.updateWithCheckpoint('s',s=>{s.prestartDrafts=[draft];});
  f.config.resolve=()=>{if(++resolves>1){const error=Error('sensitive detail');error.code='A2A_CONNECTION_CHANGED';throw error;}return {url:'http://127.0.0.1/',bearer:''};};
  const original=f.store.updateWithCheckpoint.bind(f.store);let writes=0;
  f.store.updateWithCheckpoint=(id,callback)=>{writes++;if(writes===2&&fault!=='write-failure')original(id,()=>fault==='missing'?null:{kind:'foreign',phase:'running'});if(writes>=2&&fault==='write-failure')throw Error('sensitive storage failure');return original(id,callback);};
  let failure;try{await sendA2aSession({...f,sessionId:'s',text:'question',preparedDraft:{draftId:'d',snapshot:JSON.stringify(draft)}});}catch(error){failure=error;}
  assert.equal(failure?.code,'A2A_OUTCOME_UNKNOWN',fault);assert.equal(failure.checkpointRecorded,fault==='missing',fault);assert.doesNotMatch(String(failure),/sensitive/);
  if(fault==='missing')assert.equal(f.checkpoint().phase,'unknown');
  await assert.rejects(()=>sendA2aSession({...f,sessionId:'s',text:'repeat'}),error=>error.code==='A2A_OUTCOME_UNKNOWN',fault);
 }
});
test('trailing preview is suppressed after the configured connection changes',async()=>{
 let resume,started;const gate=new Promise(resolve=>{resume=resolve;}),ready=new Promise(resolve=>{started=resolve;}),events=[];
 const f=fixture({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'hello'}]}}};started();await gate;yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:'completed'}};}});
 const pending=sendA2aSession({...f,sessionId:'s',text:'question',emit:e=>events.push(e)});await ready;f.change();await new Promise(resolve=>setTimeout(resolve,40));assert.ok(!events.some(e=>e.type==='replace'&&e.text==='hello'));resume();await assert.rejects(pending,{code:'A2A_OUTCOME_UNKNOWN'});
});
test('asynchronous preview failure aborts the run without an uncaught exception or late emit',()=>{
 const env={};for(const name of ['SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP'])if(typeof process.env[name]==='string')env[name]=process.env[name];
 const result=spawnSync(process.execPath,[path.join(__dirname,'fixtures','a2a-preview-failure.cjs')],{env,encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,`child failed: ${result.error?.message||result.stderr}`);
 const actual=JSON.parse(result.stdout);assert.deepEqual(actual,{code:'A2A_OUTCOME_UNKNOWN',message:'A2A 预览传递失败，远端执行结果未知',phase:'unknown',aborted:true,uncaught:false,late:0});
});
test('persistent A2A guard rejects foreign checkpoints, mismatched drafts and blocked sessions after SQLite reopen',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-guard-'));let store;
 try{
  store=new Store(root);const configs=[
   {checkpoint:null,drafts:[{id:'d',status:'uncertain',kind:'text'}]},
   {checkpoint:{kind:'foreign',phase:'completed'},drafts:[]},
   {checkpoint:{kind:'a2a-turn',version:1,phase:'completed',binding:{id:'other',revision:'v1'}},drafts:[]},
   {checkpoint:{kind:'a2a-turn',version:1,phase:'failed',binding:{id:'agent',revision:'v1'},recoveryDraftId:'other'},drafts:[{id:'d',status:'uncertain',kind:'text'}]},
   {checkpoint:null,drafts:[],blocked:true},
   {checkpoint:null,drafts:[],messages:[{role:'user',content:'earlier operation'}]},
  ],ids=[];
  for(const value of configs){const session=store.create();ids.push(session.id);store.updateWithCheckpoint(session.id,s=>{s.engine='a2a';s.a2aBinding={id:'agent',revision:'v1'};s.prestartDrafts=value.drafts;if(value.messages)s.messages=value.messages;if(value.blocked)s.a2aBlocked=true;return value.checkpoint;});}
  store.close();store=new Store(root);let calls=0;const config={resolve:()=>{calls++;return {url:'http://127.0.0.1/',bearer:''};}};
  for(const id of ids){assert.throws(()=>assertA2aSessionSafe(store,id),{code:'A2A_OUTCOME_UNKNOWN'});await assert.rejects(()=>sendA2aSession({store,config,sessionId:id,text:'repeat'}),{code:'A2A_OUTCOME_UNKNOWN'});}
  assert.equal(calls,0);
  const valid={engine:'a2a',a2aBinding:{id:'agent',revision:'v1'},prestartDrafts:[{id:'d',status:'uncertain'}]};
  assert.equal(isA2aSessionUncertain(valid,{kind:'a2a-turn',version:1,phase:'failed',binding:{id:'agent',revision:'v1'},recoveryDraftId:'d'}),false);
  assert.equal(isA2aSessionUncertain({...valid,a2aBlocked:true},null),true);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('storage read failure is reported as unknown without exposing backend errors',()=>{
 const store={get(){throw Error('synthetic-secret');}};let failure;
 try{assertA2aSessionSafe(store,'s');}catch(error){failure=error;}
 assert.equal(failure.code,'A2A_OUTCOME_UNKNOWN');assert.equal(failure.checkpointRecorded,false);assert.doesNotMatch(String(failure),/synthetic-secret/);
});
