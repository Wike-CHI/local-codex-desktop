'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
const {DYNAMIC_CATALOG_ID}=require('../src/a2ui-catalog.cjs');
const {issueDynamicEditContext,registerDynamicDraftLease,assertDynamicDraftLease,assertDynamicDraftsInTransaction,readDynamicDraftLease,discardDynamicDraftLease}=require('../src/a2ui-dynamic-lease.cjs');
const {createDynamicInputOrigin}=require('../src/a2ui-dynamic-input-origin.cjs');
const crypto=require('node:crypto'),key=crypto.randomBytes(32);
const storage={isEncryptionAvailable:()=>true,encryptString:text=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(text,'utf8'),c.final(),c.getAuthTag()]);},decryptString:buf=>{const d=crypto.createDecipheriv('aes-256-gcm',key,buf.subarray(0,12));d.setAuthTag(buf.subarray(-16));return Buffer.concat([d.update(buf.subarray(12,-16)),d.final()]).toString('utf8');}};
test('draft origin is committed and structural journal changes invalidate only older leases',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-lease-')),binding={id:'agent',revision:'rev'};let store;
 try{store=new Store(dir);const {id}=store.create();const create={version:'1.0',createSurface:{surfaceId:'s',catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{rows:[{name:'a'}],other:0},components:[{id:'root',component:'List',children:{path:'/rows',componentId:'input'}},{id:'input',component:'TextField',value:{'@path':'name'}}]}};
  store.updateWithCheckpoint(id,(s,cp)=>{s.engine='a2a';s.a2aBinding=binding;s.a2uiJournal={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:1,entries:[{seq:1,message:create}]};return cp;});
  const lease={store,sessionId:id,binding,surfaceId:'s',generation:1,path:'/rows/0/name',value:'draft-private-value',storage,editContext:issueDynamicEditContext({session:store.get(id),binding})};registerDynamicDraftLease(lease);
  const origin=createDynamicInputOrigin({store,storage}),owner=origin.forOwner({}),other=origin.forOwner({}),controls=owner.beginSession(id).beginView('s').open({binding,generation:1});assert.equal(controls.length,1);assert.equal(controls[0].scope,'/rows/0');
  assert.throws(()=>other.record({token:controls[0].token,value:'forged'}),/来源/);
  assert.throws(()=>owner.record({token:'forged',value:'forged'}),/来源/);
  owner.record({token:controls[0].token,value:'intermediate'});owner.record({token:controls[0].token,value:'draft-private-value'});
  let session=store.get(id);assert.equal(assertDynamicDraftLease({...lease,session}),true);assert.deepEqual(readDynamicDraftLease({...lease,session}),{value:'draft-private-value',conflicted:false});assert.equal(JSON.stringify(session.a2uiDynamicLeases).includes('/rows/0/name'),false);assert.equal(JSON.stringify(session.a2uiDynamicLeases).includes('draft-private-value'),false);
  assert.equal(Object.hasOwn(store.list().find(s=>s.id===id),'a2uiDynamicLeases'),false);
  assert.throws(()=>assertDynamicDraftLease({...lease,session,value:'forged'}),/草稿值/);
  assert.throws(()=>assertDynamicDraftLease({...lease,session,binding:{}}),/不可用|绑定/);
  assert.throws(()=>registerDynamicDraftLease({...lease,binding:{}}),/草稿无效/);
  const before=JSON.stringify(session.a2uiDynamicLeases),rollbackStore={updateWithCheckpoint:(id,fn)=>store.updateWithCheckpoint(id,(s,cp)=>{fn(s,cp);throw Error('fixture rollback');})};
  assert.throws(()=>registerDynamicDraftLease({...lease,store:rollbackStore,value:'changed'}),/rollback/);
  assert.equal(JSON.stringify(store.get(id).a2uiDynamicLeases),before);
  assert.throws(()=>registerDynamicDraftLease({...lease,storage:{isEncryptionAvailable:()=>false}}),/安全存储/);
  for(const mutate of [j=>{j.version=2;},j=>{j.catalogId='other';},j=>{j.binding={id:'other',revision:'rev'};},j=>{j.entries[0].message.createSurface.dataModel.rows[0].name='changed';}]){
   const badStore={updateWithCheckpoint:(id,fn)=>store.updateWithCheckpoint(id,(s,cp)=>{mutate(s.a2uiJournal);return fn(s,cp);})};
   assert.throws(()=>registerDynamicDraftLease({...lease,store:badStore}),/上下文已过期/);assert.equal(JSON.stringify(store.get(id).a2uiDynamicLeases),before);
  }
  function append(message){store.updateWithCheckpoint(id,(s,cp)=>{const j=s.a2uiJournal;j.seq++;j.entries.push({seq:j.seq,message});return cp;});}
  append({version:'1.0',updateDataModel:{surfaceId:'s',path:'/other',value:1}});assert.equal(assertDynamicDraftLease({...lease,session:store.get(id)}),true);assert.throws(()=>registerDynamicDraftLease(lease),/过期/);assert.throws(()=>owner.record({token:controls[0].token,value:'late'}),/过期/);owner.close();assert.throws(()=>owner.record({token:controls[0].token,value:'closed'}),/窗口已关闭/);other.close();
  append({version:'1.0',updateComponents:{surfaceId:'s',components:[{id:'input',component:'TextField',value:{'@path':'name'}}]}});
  assert.throws(()=>assertDynamicDraftLease({...lease,session:store.get(id)}),/结构已变化/);
  assert.deepEqual(readDynamicDraftLease({...lease,session:store.get(id)}),{value:'draft-private-value',conflicted:true});
  assert.throws(()=>registerDynamicDraftLease({...lease,editContext:issueDynamicEditContext({session:store.get(id),binding})}),/结构已变化/);assert.throws(()=>assertDynamicDraftLease({...lease,session:store.get(id)}),/结构已变化/);
  store.close();store=new Store(dir);assert.throws(()=>assertDynamicDraftLease({...lease,session:store.get(id)}),/结构已变化/);
  const reopened={...lease,store,editContext:issueDynamicEditContext({session:store.get(id),binding})};assert.throws(()=>discardDynamicDraftLease({...reopened,binding:{id:'other',revision:'rev'}}),/绑定/);
  discardDynamicDraftLease(reopened);assert.equal(store.get(id).a2uiDynamicLeases.length,0);registerDynamicDraftLease(reopened);
  assert.equal(assertDynamicDraftLease({...reopened,session:store.get(id)}),true);
  const drafts=[{surfaceId:'s',generation:1,entries:[['/rows/0/name','draft-private-value']]}];
  store.updateWithCheckpoint(id,(session,cp)=>{assertDynamicDraftsInTransaction({session,binding,drafts,storage});return cp;});
  assert.throws(()=>store.updateWithCheckpoint(id,(session,cp)=>{assertDynamicDraftsInTransaction({session,binding,drafts:[{...drafts[0],entries:[['/rows/0/name','forged']]}],storage});return cp;}),/草稿值/);
  append({version:'1.0',updateDataModel:{surfaceId:'s',path:'/rows/0/id',value:'different-person'}});
  assert.throws(()=>assertDynamicDraftLease({...reopened,session:store.get(id)}),/结构已变化/);
  assert.throws(()=>store.updateWithCheckpoint(id,(session,cp)=>{assertDynamicDraftsInTransaction({session,binding,drafts,storage});return {...cp,phase:'running'};}),/结构已变化/);
  assert.equal(store.getCheckpoint(id),null);
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-lease-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('public session projection never returns internal dynamic lease metadata',()=>{
 const vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'../src/main.cjs'),'utf8').split(/\r?\n/).find(line=>line.startsWith('function publicSession(id)'));
 assert.ok(source);for(const prestartDrafts of [undefined,[]]){
  const session={id:'fixture',a2uiDynamicLeases:[{ciphertext:'SYNTHETIC'}],...(prestartDrafts?{prestartDrafts}:{})};
  const result=vm.runInNewContext(source+'\npublicSession("fixture")',{store:{get:()=>structuredClone(session)},safeStorage:{isEncryptionAvailable:()=>false}});
  assert.equal(Object.hasOwn(result,'a2uiDynamicLeases'),false);
 }
});
test('absolute root and nested fields conflict on equal, ancestor and array updates',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-lease-')),binding={id:'agent',revision:'rev'};let store;
 try{store=new Store(dir);const {id}=store.create();const create={version:'1.0',createSurface:{surfaceId:'s',catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{rows:[{name:'a'}],title:'old',profile:{name:'old'},choice:['a']},components:[{id:'root',component:'Column',children:['title','profile','choice','list']},{id:'title',component:'TextField',value:{'@path':'/title'}},{id:'profile',component:'TextField',value:{'@path':'/profile/name'}},{id:'choice',component:'ChoicePicker',value:{'@path':'/choice'},variant:'multipleSelection',options:[{value:'a',label:'A'},{value:'b',label:'B'}]},{id:'list',component:'List',children:{path:'/rows',componentId:'row'}},{id:'row',component:'TextField',value:{'@path':'name'}}]}};
  store.updateWithCheckpoint(id,(s,cp)=>{s.engine='a2a';s.a2aBinding=binding;s.a2uiJournal={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:1,entries:[{seq:1,message:create}]};return cp;});
  const context=issueDynamicEditContext({session:store.get(id),binding});
  const lease=(p,v)=>({store,sessionId:id,binding,surfaceId:'s',generation:1,path:p,value:v,storage,editContext:context});
  const title=lease('/title','local'),profile=lease('/profile/name','local'),choice=lease('/choice',['b']);for(const item of [title,profile,choice])registerDynamicDraftLease(item);
  const append=(path,value)=>store.updateWithCheckpoint(id,(s,cp)=>{const j=s.a2uiJournal;j.seq++;j.entries.push({seq:j.seq,message:{version:'1.0',updateDataModel:{surfaceId:'s',path,value}}});return cp;});
  for(let i=0;i<100;i++)append('/other',i);
  let rebuilt=0,scanned=0;const drafts=[{surfaceId:'s',generation:1,entries:[['/title','local'],['/profile/name','local'],['/choice',['b']]]}];
  store.updateWithCheckpoint(id,(session,cp)=>{assertDynamicDraftsInTransaction({session,binding,drafts,storage,onRebuild:()=>rebuilt++,onJournalEntry:()=>scanned++});return cp;});
  assert.equal(rebuilt,2);assert.equal(scanned,300);
  let perKeyRebuilds=0;const recentContext=issueDynamicEditContext({session:store.get(id),binding,onRebuild:()=>perKeyRebuilds++});
  for(let i=0;i<10;i++)registerDynamicDraftLease({...title,editContext:recentContext,value:'local'});
  assert.equal(perKeyRebuilds,1,'same journal origin is rebuilt only on the first key');
  append('/title','remote');assert.throws(()=>assertDynamicDraftLease({...title,session:store.get(id)}),/结构已变化/);assert.doesNotThrow(()=>assertDynamicDraftLease({...profile,session:store.get(id)}));
  append('/profile',{name:'remote'});assert.throws(()=>assertDynamicDraftLease({...profile,session:store.get(id)}),/结构已变化/);
  append('/choice',['a','b']);assert.throws(()=>assertDynamicDraftLease({...choice,session:store.get(id)}),/结构已变化/);
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-lease-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('trusted input origins replace only their own surface, revoke old tokens and stay bounded',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-lease-')),binding={id:'agent',revision:'rev'};let store;
 try{store=new Store(dir);const {id}=store.create();const create=surfaceId=>({version:'1.0',createSurface:{surfaceId,catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{name:'a'},components:[{id:'root',component:'TextField',value:{'@path':'/name'}}]}});
  store.updateWithCheckpoint(id,(s,cp)=>{s.engine='a2a';s.a2aBinding=binding;s.a2uiJournal={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:2,entries:[{seq:1,message:create('one')},{seq:2,message:create('two')}]};return cp;});
  const origin=createDynamicInputOrigin({store,storage}),ownerOne=origin.forOwner({}),ownerTwo=origin.forOwner({}),sessionOne=ownerOne.beginSession(id),sessionTwo=ownerTwo.beginSession(id);
  let view=sessionOne.beginView('one'),old=view.open({binding,generation:1})[0].token;const otherView=sessionOne.beginView('two'),otherForm=otherView.open({binding,generation:1})[0].token,otherOwner=sessionTwo.beginView('one').open({binding,generation:1})[0].token;
  assert.throws(()=>ownerOne.record({token:otherOwner,value:'forged'}),/来源/);ownerTwo.record({token:otherOwner,value:'still bound'});
  for(let i=0;i<100;i++){view.close();view=sessionOne.beginView('one');const next=view.open({binding,generation:1})[0].token;assert.throws(()=>ownerOne.record({token:old,value:'stale'}),/来源/);old=next;assert.equal(origin.stats().contexts,3);assert.equal(origin.stats().tokens,3);}
  ownerOne.record({token:otherForm,value:'other form'});view.close();assert.throws(()=>ownerOne.record({token:old,value:'closed'}),/来源/);ownerOne.record({token:otherForm,value:'other form remains'});ownerTwo.record({token:otherOwner,value:'other owner remains'});
  const reopened=sessionOne.beginView('one'),reopenedOne=reopened.open({binding,generation:1})[0].token;sessionOne.close();assert.throws(()=>ownerOne.record({token:reopenedOne,value:'late'}),/来源/);assert.throws(()=>ownerOne.record({token:otherForm,value:'late'}),/来源/);ownerTwo.record({token:otherOwner,value:'still bound'});
  const owners=[];for(let i=0;i<15;i++){const o=origin.forOwner({});owners.push(o);o.beginSession(id).beginView('one').open({binding,generation:1});}assert.equal(origin.stats().contexts,16);
  const extra=origin.forOwner({}),extraSession=extra.beginSession(id),extraView=extraSession.beginView('one');assert.throws(()=>extraView.open({binding,generation:1}),/上下文过多/);
  ownerTwo.close();assert.equal(origin.stats().contexts,15);const replacement=extraSession.beginView('two');const stale=replacement.open({binding,generation:1})[0].token;replacement.close();assert.throws(()=>extra.record({token:stale,value:'stale'}),/来源/);
  extra.close();ownerOne.close();for(const owner of owners)owner.close();
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-lease-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('trusted input origins enforce the estimated memory budget before a second large context',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-lease-')),binding={id:'agent',revision:'rev'};let store;
 try{store=new Store(dir);const {id}=store.create(),create={version:'1.0',createSurface:{surfaceId:'s',catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{name:'a'},components:[{id:'root',component:'TextField',value:{'@path':'/name'}}]}};
  store.updateWithCheckpoint(id,(s,cp)=>{const entries=[{seq:1,message:create}];for(let i=0;i<18;i++)entries.push({seq:i+2,message:{version:'1.0',updateDataModel:{surfaceId:'s',path:'/padding',value:'x'.repeat(100000)}}});s.engine='a2a';s.a2aBinding=binding;s.a2uiJournal={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:entries.length,entries};return cp;});
  const origin=createDynamicInputOrigin({store,storage}),owner=origin.forOwner({}),other=origin.forOwner({}),first=owner.beginSession(id).beginView('s').open({binding,generation:1})[0];
  assert.ok(origin.stats().estimatedBytes>80*1024*1024);assert.throws(()=>other.beginSession(id).beginView('s').open({binding,generation:1}),/上下文过多/);assert.equal(origin.stats().contexts,1);
  owner.record({token:first.token,value:'ok'});owner.close();other.close();assert.equal(origin.stats().estimatedBytes,0);
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-lease-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('one session can open all sixteen surfaces and revoke one view without touching others',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-lease-')),binding={id:'agent',revision:'rev'};let store;
 try{store=new Store(dir);const {id}=store.create();store.updateWithCheckpoint(id,(s,cp)=>{const entries=[];for(let i=0;i<16;i++)entries.push({seq:i+1,message:{version:'1.0',createSurface:{surfaceId:'s'+i,catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{name:'a'},components:[{id:'root',component:'TextField',value:{'@path':'/name'}}]}}});s.engine='a2a';s.a2aBinding=binding;s.a2uiJournal={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:entries.length,entries};return cp;});
  const origin=createDynamicInputOrigin({store,storage}),owner=origin.forOwner({}),session=owner.beginSession(id),tokens=[],views=[];for(let i=0;i<16;i++){views.push(session.beginView('s'+i));tokens.push(views[i].open({binding,generation:1})[0].token);}
  assert.equal(origin.stats().contexts,16);assert.equal(origin.stats().tokens,16);
  views[5].close();assert.throws(()=>owner.record({token:tokens[5],value:'late'}),/来源/);owner.record({token:tokens[6],value:'still editable'});
  assert.equal(origin.stats().contexts,15);session.close();assert.equal(origin.stats().contexts,0);assert.equal(origin.stats().estimatedBytes,0);assert.throws(()=>owner.record({token:tokens[6],value:'late'}),/来源/);owner.close();
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-lease-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('closed owner, session and view capabilities reject late opens without closing replacements',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-lease-')),binding={id:'agent',revision:'rev'};let store;
 try{store=new Store(dir);const {id}=store.create(),message={version:'1.0',createSurface:{surfaceId:'s',catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{name:'a'},components:[{id:'root',component:'TextField',value:{'@path':'/name'}}]}};
  store.updateWithCheckpoint(id,(s,cp)=>{s.engine='a2a';s.a2aBinding=binding;s.a2uiJournal={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:1,entries:[{seq:1,message}]};return cp;});
  const origin=createDynamicInputOrigin({store,storage}),ownerIdentity={},owner=origin.forOwner(ownerIdentity),other=origin.forOwner({}),session=owner.beginSession(id),view=session.beginView('s');
  const first=view.open({binding,generation:1})[0].token,otherSession=other.beginSession(id),otherView=otherSession.beginView('s'),otherToken=otherView.open({binding,generation:1})[0].token;
  const lateViewOpen=()=>view.open({binding,generation:1});session.close();assert.throws(lateViewOpen,/会话已关闭/);assert.throws(()=>owner.record({token:first,value:'late'}),/来源/);
  const nextSession=owner.beginSession(id),nextView=nextSession.beginView('s'),nextToken=nextView.open({binding,generation:1})[0].token;
  assert.throws(()=>session.close(),/会话已关闭/);owner.record({token:nextToken,value:'new'});other.record({token:otherToken,value:'other'});
  nextView.close();assert.throws(()=>nextView.open({binding,generation:1}),/视图已关闭/);
  const replacement=nextSession.beginView('s'),replacementToken=replacement.open({binding,generation:1})[0].token;
  assert.throws(()=>nextView.close(),/视图已关闭/);owner.record({token:replacementToken,value:'replacement'});
  owner.close();owner.close();for(const action of [()=>owner.beginSession(id),()=>owner.record({token:replacementToken,value:'late'}),()=>replacement.open({binding,generation:1})])assert.throws(action,/窗口已关闭/);
  assert.strictEqual(origin.forOwner(ownerIdentity),owner);assert.throws(()=>origin.forOwner(ownerIdentity).beginSession(id),/窗口已关闭/);assert.equal(origin.open,undefined);assert.equal(owner.closeSession,undefined);assert.equal(owner.closeView,undefined);
  const bounded=origin.forOwner({}),many=[];for(let i=0;i<16;i++)many.push(bounded.beginSession('session-'+i));assert.throws(()=>bounded.beginSession('session-overflow'),/会话过多/);
  for(let i=0;i<16;i++)many[0].beginView('surface-'+i);assert.throws(()=>many[0].beginView('surface-overflow'),/视图过多/);assert.throws(()=>many[0].beginView('surface-0'),/视图已打开/);bounded.close();
  other.record({token:otherToken,value:'other survives'});other.close();assert.equal(origin.stats().contexts,0);
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-lease-'))fs.rmSync(dir,{recursive:true,force:true});}
});
