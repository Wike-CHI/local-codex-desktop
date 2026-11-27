'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');const {sendA2aSession}=require('../src/a2a-session-service.cjs');
const binding={id:'agent',revision:'v1'};
const create={version:'1.0',createSurface:{surfaceId:'form',sendDataModel:true,dataModel:{name:'old',other:'server'},components:[{id:'root',component:'Column',children:['name','other','go']},{id:'name',component:'TextField',value:{'@path':'/name'}},{id:'other',component:'TextField',value:{'@path':'/other'}},{id:'go',component:'Button',action:{event:{name:'save',context:{name:{'@path':'/name'}}}}}]}};
function setup(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'outbound-service-'));const store=new Store(dir),s=store.create();const draft={id:'draft-id',kind:'a2ui',a2uiDirtyEncrypted:'encrypted',status:'safe'};store.update(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;x.a2uiJournal={version:1,binding,seq:1,entries:[{seq:1,message:create}]};x.prestartDrafts=[draft];});return {dir,store,id:s.id,draft};}
function payload(){return {seq:1,binding,model:{version:'1.0',surfaces:{form:{name:'new',other:'draft'}}},drafts:[{surfaceId:'form',generation:1,entries:[['/name','new'],['/other','draft']]}],action:{surfaceId:'form',sourceComponentId:'go',name:'save',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'},userMessage:''},submitted:{surfaceId:'form',generation:1,entries:[['/name','new']]}};}
test('action sends protocol metadata and commits only submitted baseline with checkpoint',async()=>{
 const f=setup();let input;const events=[];try{
 await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:d=>({...d,status:'backup'})},emit:e=>events.push(e),transportFactory:()=>({async *stream(x){input=x;yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}})});
 assert.equal(input.text,'');assert.deepEqual(JSON.parse(JSON.stringify(input.metadata.a2uiRendererDataModel)),payload().model);assert.equal(input.messages[0].action.name,'save');
 assert.equal(f.store.getCheckpoint(f.id).phase,'completed');assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');const j=f.store.get(f.id).a2uiJournal;assert.equal(j.seq,2);assert.deepEqual(j.entries[1].message.updateDataModel,{surfaceId:'form',path:'/name',value:'new'});assert.ok(events.findIndex(x=>x.type==='prestart-verified')<events.findIndex(x=>x.type==='a2ui'));
 f.store.close();f.store=new Store(f.dir);assert.equal(f.store.get(f.id).a2uiJournal.entries[1].message.updateDataModel.value,'new');assert.equal(f.store.get(f.id).messages[0].content,'[A2UI 表单操作]');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('untrusted models and changed journal never dispatch',async()=>{
 const f=setup();let called=false;try{const p=payload();p.model.surfaces.form.name='forged';await assert.rejects(()=>sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'',structured:p,preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>null},transportFactory:()=>({async *stream(){called=true;}})}),/数据模型已变化/);assert.equal(called,false);assert.equal(f.store.getCheckpoint(f.id),null);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'safe');}finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('server update during action retains encrypted draft and avoids stale promotion',async()=>{
 const f=setup(),events=[];try{
  await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('must not settle');}},emit:e=>events.push(e),transportFactory:()=>({async *stream(){require('../src/a2ui-journal.cjs').appendA2uiMessage({store:f.store,sessionId:f.id,binding,message:{version:'1.0',updateDataModel:{surfaceId:'form',path:'/name',value:'server-new'}}});yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}})});
  assert.equal(f.store.getCheckpoint(f.id).phase,'completed');assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');assert.equal(f.store.get(f.id).a2uiJournal.seq,2);assert.ok(events.some(x=>x.type==='a2ui-action-conflict'&&/请勿直接重发/.test(x.message)));assert.ok(!events.some(x=>x.type==='prestart-verified'));
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('same-sequence replacement during action cannot promote stale draft',async()=>{
 const f=setup(),events=[];try{
  await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('must not settle');}},emit:e=>events.push(e),transportFactory:()=>({async *stream(){f.store.update(f.id,s=>{s.a2uiJournal.entries[0].message.createSurface.dataModel.name='other';});yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}})});
  assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');assert.ok(events.some(x=>x.type==='a2ui-action-conflict'));
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('interrupted action keeps the draft and never promotes the baseline',async()=>{
 const f=setup();try{
  await assert.rejects(()=>sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('must not settle');}},transportFactory:()=>({async *stream(){throw Error('disconnected');}})}),{code:'A2A_OUTCOME_UNKNOWN'});
  assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'uncertain');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('ordinary text keeps encrypted form edits as backup on success and uncertain on disconnect',async()=>{
 for(const fails of [false,true]){const f=setup();try{const draft={id:f.draft.id,kind:'text',text:'question',attachments:[],a2uiDirtyEncrypted:'encrypted',status:'safe'};f.store.update(f.id,s=>{s.prestartDrafts=[draft];});const structured=payload();delete structured.action;delete structured.submitted;let input;
  const request=sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'question',structured,preparedDraft:{draftId:draft.id,snapshot:JSON.stringify(draft),settle:d=>({id:d.id,kind:'a2ui',a2uiDirtyEncrypted:d.a2uiDirtyEncrypted,status:'backup'})},transportFactory:()=>({async *stream(x){input=x;if(fails)throw Error('lost');yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}})});
  if(fails)await assert.rejects(request,{code:'A2A_OUTCOME_UNKNOWN'});else await request;
  assert.deepEqual(JSON.parse(JSON.stringify(input.metadata.a2uiRendererDataModel)),structured.model);const saved=f.store.get(f.id).prestartDrafts[0];assert.equal(saved.a2uiDirtyEncrypted,'encrypted');assert.equal(saved.kind,fails?'text':'a2ui');assert.equal(saved.status,fails?'uncertain':'backup');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('nonsync-only encrypted form edits never leave device and survive text success and unknown',async()=>{
 for(const fails of [false,true]){const f=setup();try{
  const nonsync={version:'1.0',createSurface:{surfaceId:'private',sendDataModel:false,dataModel:{secret:'server'},components:[{id:'root',component:'TextField',value:{'@path':'/secret'}}]}};
  const draft={id:f.draft.id,kind:'text',text:'question',attachments:[],a2uiDirtyEncrypted:'encrypted-private-draft',status:'safe'};
  f.store.update(f.id,s=>{s.prestartDrafts=[draft];s.a2uiJournal.seq=2;s.a2uiJournal.entries.push({seq:2,message:nonsync});});
  const structured={seq:2,binding,model:{version:'1.0',surfaces:{form:{name:'old',other:'server'}}},drafts:[]};let sent;
  const params={store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'question',structured,preparedDraft:{draftId:draft.id,snapshot:JSON.stringify(draft),settle:d=>({id:d.id,kind:'a2ui',a2uiDirtyEncrypted:d.a2uiDirtyEncrypted,status:'backup'})},transportFactory:()=>({async *stream(x){sent=x;if(fails)throw Error('lost');yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}})};
  await assert.rejects(()=>sendA2aSession({...params,preparedDraft:{draftId:draft.id,snapshot:JSON.stringify(draft)}}),/恢复草稿不可用/);
  if(fails)await assert.rejects(()=>sendA2aSession(params),{code:'A2A_OUTCOME_UNKNOWN'});else await sendA2aSession(params);
  assert.equal(Object.hasOwn(sent.metadata.a2uiRendererDataModel.surfaces,'private'),false);assert.equal(JSON.stringify(sent).includes('encrypted-private-draft'),false);
  const saved=f.store.get(f.id).prestartDrafts[0];assert.equal(saved.a2uiDirtyEncrypted,'encrypted-private-draft');assert.equal(saved.kind,fails?'text':'a2ui');assert.equal(saved.status,fails?'uncertain':'backup');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('action result merges unrelated server updates and preserves conflict drafts for both connection modes',async()=>{
 const scenarios=[
  {name:'unrelated',message:{version:'1.0',updateDataModel:{surfaceId:'form',path:'/other',value:'remote'}},conflict:false},
  {name:'same-path',message:{version:'1.0',updateDataModel:{surfaceId:'form',path:'/name',value:'remote'}},conflict:true},
  {name:'deleted',message:{version:'1.0',deleteSurface:{surfaceId:'form'}},conflict:true},
 ];
 for(const bearer of ['', 'synthetic-key'])for(const scenario of scenarios){const f=setup(),events=[];let settles=0;try{
  await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:d=>{settles++;return {...d,status:'backup'};}},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[scenario.message],metadata:{mimeType:'application/a2ui+json'}}]};}})});
  assert.equal(f.store.getCheckpoint(f.id).phase,'completed',scenario.name);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');
  const journal=f.store.get(f.id).a2uiJournal;assert.deepEqual(journal.entries[1].message,scenario.message);
  assert.equal(settles,scenario.conflict?0:1);assert.equal(events.some(x=>x.type==='prestart-verified'),!scenario.conflict);assert.equal(events.some(x=>x.type==='a2ui-action-conflict'),scenario.conflict);
  assert.equal(journal.seq,scenario.conflict?2:3);if(!scenario.conflict)assert.deepEqual(journal.entries[2].message.updateDataModel,{surfaceId:'form',path:'/name',value:'new'});
  f.store.close();f.store=new Store(f.dir);assert.equal(f.store.getCheckpoint(f.id).phase,'completed');assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');assert.equal(f.store.get(f.id).prestartDrafts[0].a2uiActionCompletedConflict===true,scenario.conflict);
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('real HTTP agent updates unrelated, submitted or deleted surface during an action',async()=>{
 const http=require('node:http');let nextMessage,expectedBearer,requests=0;
 const server=http.createServer((req,res)=>{let body='';req.setEncoding('utf8');req.on('data',x=>body+=x);req.on('end',()=>{const request=JSON.parse(body);if((req.headers.authorization||'')!==expectedBearer||request.params?.message?.parts?.[0]?.metadata?.mimeType!=='application/a2ui+json'){res.writeHead(400);res.end();return;}requests++;res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({jsonrpc:'2.0',id:request.id,result:{kind:'status-update',taskId:'task-1',contextId:'context-1',final:true,status:{state:'completed',message:{kind:'message',role:'agent',messageId:'result',parts:[{kind:'data',data:[nextMessage],metadata:{mimeType:'application/a2ui+json'}}]}}}})+'\n\n');});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{
  for(const bearer of ['', 'synthetic-key'])for(const [message,conflict] of [[{version:'1.0',updateDataModel:{surfaceId:'form',path:'/other',value:'remote'}},false],[{version:'1.0',updateDataModel:{surfaceId:'form',path:'/name',value:'remote'}},true],[{version:'1.0',deleteSurface:{surfaceId:'form'}},true]]){const f=setup(),events=[];try{nextMessage=message;expectedBearer=bearer?'Bearer '+bearer:'';await sendA2aSession({store:f.store,config:{resolve:()=>({url:`http://127.0.0.1:${server.address().port}/`,bearer})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:d=>({...d,status:'backup'})},emit:e=>events.push(e)});assert.equal(f.store.getCheckpoint(f.id).phase,'completed');assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');assert.equal(events.some(e=>e.type==='a2ui-action-conflict'),conflict);assert.equal(events.some(e=>e.type==='prestart-verified'),!conflict);}finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
  assert.equal(requests,6);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('action input-required and auth-required retain drafts and task without claiming completion',async()=>{
 for(const bearer of ['', 'synthetic-key'])for(const phase of ['input-required','auth-required'])for(const path of ['/name','/other']){const f=setup(),events=[];let settles=0;try{
  await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{settles++;return null;}},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'task-1',contextId:'context-1',final:true,status:{state:phase,message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[{version:'1.0',updateDataModel:{surfaceId:'form',path,value:'remote'}}],metadata:{mimeType:'application/a2ui+json'}}]}}};}})});
  assert.equal(settles,0);assert.equal(f.store.getCheckpoint(f.id).phase,phase);assert.equal(f.store.get(f.id).a2aTaskId,'task-1');assert.equal(f.store.get(f.id).a2uiJournal.seq,2);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'backup');assert.equal(f.store.get(f.id).prestartDrafts[0].a2uiActionPending,phase);assert.notEqual(f.store.get(f.id).prestartDrafts[0].a2uiActionCompletedConflict,true);assert.ok(events.some(e=>e.type==='a2ui-action-pending'&&e.phase===phase));assert.ok(!events.some(e=>e.type==='prestart-verified'||e.type==='a2ui-action-conflict'));
  f.store.close();f.store=new Store(f.dir);assert.equal(f.store.getCheckpoint(f.id).phase,phase);assert.equal(f.store.get(f.id).a2aTaskId,'task-1');assert.equal(f.store.get(f.id).prestartDrafts[0].a2uiActionPending,phase);
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('pending action resolves only on explicit completion of the same bound task',async()=>{
 for(const bearer of ['', 'synthetic-key'])for(const phase of ['input-required','auth-required'])for(const outcome of ['same','different','failed','message']){const f=setup(),events=[];try{
  const config={resolve:()=>({url:'http://127.0.0.1/',bearer})};
  await sendA2aSession({store:f.store,config,sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('must not settle');}},transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:phase}};}})});
  const textDraft={id:'follow-up',kind:'text',text:'continue',attachments:[],status:'safe'};f.store.update(f.id,s=>s.prestartDrafts.push(textDraft));
  const structured={seq:1,binding,model:{version:'1.0',surfaces:{form:{name:'old',other:'server'}}},drafts:[]};
  const send=()=>sendA2aSession({store:f.store,config,sessionId:f.id,text:'continue',structured,preparedDraft:{draftId:textDraft.id,snapshot:JSON.stringify(textDraft)},emit:e=>events.push(e),transportFactory:()=>({async *stream(){if(outcome==='message')yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};else yield {kind:'status-update',taskId:outcome==='different'?'other':'t',contextId:'c',final:true,status:{state:outcome==='failed'?'failed':'completed'}};}})});
  if(outcome==='different')await assert.rejects(send,{code:'A2A_OUTCOME_UNKNOWN'});else await send();
  const saved=f.store.get(f.id).prestartDrafts.find(d=>d.id===f.draft.id);assert.equal(saved.status,'backup');assert.equal(saved.a2uiActionPendingResolved===true,outcome==='same');assert.equal(saved.a2uiActionPending,outcome==='same'?undefined:phase);assert.equal(events.some(e=>e.type==='a2ui-action-resolved'),outcome==='same');
  f.store.close();f.store=new Store(f.dir);const reopened=f.store.get(f.id).prestartDrafts.find(d=>d.id===f.draft.id);assert.equal(reopened.a2uiActionPendingResolved===true,outcome==='same');assert.equal(reopened.a2uiActionPending,outcome==='same'?undefined:phase);
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('pending task can switch phase and complete across SQLite reopen',async()=>{
 for(const bearer of ['', 'synthetic-key'])for(const first of ['input-required','auth-required']){const f=setup(),config={resolve:()=>({url:'http://127.0.0.1/',bearer})},second=first==='input-required'?'auth-required':'input-required';try{
  await sendA2aSession({store:f.store,config,sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('unexpected');}},transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:first}};}})});
  for(const [i,phase] of [second,'completed'].entries()){
   f.store.close();f.store=new Store(f.dir);const draft={id:'follow-'+i,kind:'text',text:'continue',attachments:[],status:'safe'};f.store.update(f.id,s=>s.prestartDrafts.push(draft));const events=[];
   await sendA2aSession({store:f.store,config,sessionId:f.id,text:'continue',structured:{seq:1,binding,model:{version:'1.0',surfaces:{form:{name:'old',other:'server'}}},drafts:[]},preparedDraft:{draftId:draft.id,snapshot:JSON.stringify(draft)},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:phase}};}})});
   const saved=f.store.get(f.id).prestartDrafts.find(d=>d.id===f.draft.id);assert.equal(saved.status,'backup');assert.equal(saved.a2uiActionPending,phase==='completed'?undefined:phase);assert.equal(saved.a2uiActionPendingResolved===true,phase==='completed');assert.ok(events.some(e=>e.type===(phase==='completed'?'a2ui-action-resolved':'a2ui-action-pending')));
  }
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('pending follow-up A2UI and checkpoint roll back together on terminal failure',async()=>{
 for(const bearer of ['', 'synthetic-key'])for(const phase of ['completed','input-required','auth-required']){const f=setup(),config={resolve:()=>({url:'http://127.0.0.1/',bearer})},events=[];try{
  await sendA2aSession({store:f.store,config,sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('unexpected');}},transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:'input-required'}};}})});
  const draft={id:'follow',kind:'text',text:'continue',attachments:[],status:'safe'};f.store.update(f.id,s=>s.prestartDrafts.push(draft));const original=f.store.updateWithCheckpoint.bind(f.store);let failed=false;f.store.updateWithCheckpoint=(id,fn)=>original(id,(session,checkpoint)=>{const next=fn(session,checkpoint);if(next?.phase===phase&&!failed){failed=true;throw Error('synthetic storage failure');}return next;});
  await assert.rejects(()=>sendA2aSession({store:f.store,config,sessionId:f.id,text:'continue',structured:{seq:1,binding,model:{version:'1.0',surfaces:{form:{name:'old',other:'server'}}},drafts:[]},preparedDraft:{draftId:draft.id,snapshot:JSON.stringify(draft)},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:phase,message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[{version:'1.0',updateDataModel:{surfaceId:'form',path:'/other',value:'remote'}}],metadata:{mimeType:'application/a2ui+json'}}]}}};}})}),{code:'A2A_OUTCOME_UNKNOWN'});
  assert.ok(failed);assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts.find(d=>d.id===f.draft.id).a2uiActionPending,'input-required');assert.ok(!events.some(e=>['a2ui','prestart-verified','a2ui-action-pending','a2ui-action-resolved'].includes(e.type)));
  f.store.close();f.store=new Store(f.dir);assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts.find(d=>d.id===f.draft.id).a2uiActionPending,'input-required');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('deleting the action surface conflicts even when no edited paths were submitted',async()=>{
 for(const bearer of ['', 'synthetic-key']){const f=setup(),events=[],p=payload();try{
  p.model.surfaces.form.name='old';p.drafts[0].entries=[['/other','draft']];p.action.context.name='old';p.submitted.entries=[];
  await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer})},sessionId:f.id,text:'',structured:p,preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:()=>{throw Error('must not settle');}},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:'completed',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[{version:'1.0',deleteSurface:{surfaceId:'form'}}],metadata:{mimeType:'application/a2ui+json'}}]}}};}})});
  assert.equal(f.store.getCheckpoint(f.id).phase,'completed');assert.equal(f.store.get(f.id).a2uiJournal.seq,2);assert.equal(f.store.get(f.id).prestartDrafts[0].a2uiActionCompletedConflict,true);assert.ok(events.some(e=>e.type==='a2ui-action-conflict'));assert.ok(!events.some(e=>e.type==='prestart-verified'));
  f.store.close();f.store=new Store(f.dir);assert.equal(f.store.get(f.id).prestartDrafts[0].a2uiActionCompletedConflict,true);
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('action updates stay buffered until terminal commit in both connection modes',async()=>{
 for(const bearer of ['', 'synthetic-key']){const f=setup(),events=[];try{
  await sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:d=>({...d,status:'backup'})},emit:e=>events.push(e),transportFactory:()=>({async *stream(){
   yield {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[{version:'1.0',updateDataModel:{surfaceId:'form',path:'/other',value:'remote'}}],metadata:{mimeType:'application/a2ui+json'}}]}}};
   assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.ok(!events.some(e=>e.type==='a2ui'));
   yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:'completed'}};
  }})});
  assert.equal(f.store.getCheckpoint(f.id).phase,'completed');assert.equal(f.store.get(f.id).a2uiJournal.seq,3);assert.equal(events.filter(e=>e.type==='a2ui').length,2);
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
test('unauthenticated action update and promotion roll back on terminal storage failure',async()=>{
 const f=setup(),events=[],original=f.store.updateWithCheckpoint.bind(f.store);let failed=false;try{
  f.store.updateWithCheckpoint=(id,fn)=>original(id,(session,checkpoint)=>{const next=fn(session,checkpoint);if(next?.phase==='completed'&&!failed){failed=true;throw Error('synthetic storage failure');}return next;});
  await assert.rejects(()=>sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer:''})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:d=>({...d,status:'backup'})},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[{version:'1.0',updateDataModel:{surfaceId:'form',path:'/other',value:'remote'}}],metadata:{mimeType:'application/a2ui+json'}},{kind:'text',text:'ok'}]};}})}),{code:'A2A_OUTCOME_UNKNOWN'});
  assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'uncertain');assert.ok(!events.some(e=>e.type==='a2ui'||e.type==='prestart-verified'));f.store.close();f.store=new Store(f.dir);assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'uncertain');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('authenticated and pending action commits roll back on storage failure',async()=>{
 for(const bearer of ['', 'synthetic-key'])for(const phase of ['completed','input-required','auth-required']){const f=setup(),events=[],original=f.store.updateWithCheckpoint.bind(f.store);let failed=false;try{
  f.store.updateWithCheckpoint=(id,fn)=>original(id,(session,checkpoint)=>{const next=fn(session,checkpoint);if(next?.phase===phase&&!failed){failed=true;throw Error('synthetic storage failure');}return next;});
  await assert.rejects(()=>sendA2aSession({store:f.store,config:{resolve:()=>({url:'http://127.0.0.1/',bearer})},sessionId:f.id,text:'',structured:payload(),preparedDraft:{draftId:f.draft.id,snapshot:JSON.stringify(f.draft),settle:d=>({...d,status:'backup'})},emit:e=>events.push(e),transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:phase,message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:[{version:'1.0',updateDataModel:{surfaceId:'form',path:'/other',value:'remote'}}],metadata:{mimeType:'application/a2ui+json'}}]}}};}})}),{code:'A2A_OUTCOME_UNKNOWN'});
  assert.ok(failed);assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'uncertain');assert.ok(!events.some(e=>['a2ui','prestart-verified','a2ui-action-pending','a2ui-action-conflict'].includes(e.type)));
  f.store.close();f.store=new Store(f.dir);assert.equal(f.store.getCheckpoint(f.id).phase,'unknown');assert.equal(f.store.get(f.id).a2uiJournal.seq,1);assert.equal(f.store.get(f.id).prestartDrafts[0].status,'uncertain');
 }finally{f.store.close();fs.rmSync(f.dir,{recursive:true,force:true});}}
});
