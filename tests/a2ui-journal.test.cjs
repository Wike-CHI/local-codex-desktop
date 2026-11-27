'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
const {bindA2aSession,sendA2aSession}=require('../src/a2a-session-service.cjs');
const {appendA2uiMessage}=require('../src/a2ui-journal.cjs');
const {MIME}=require('../src/a2a-transport.cjs');
const create=value=>({version:'1.0',createSurface:{surfaceId:'same',sendDataModel:true,dataModel:{value},components:[]}});
const update=value=>({version:'1.0',updateDataModel:{surfaceId:'same',path:'/value',value}});
async function server(messages){const s=http.createServer((req,res)=>{let body='';req.on('data',x=>body+=x);req.on('end',()=>{const {id}=JSON.parse(body);res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(`data: ${JSON.stringify({jsonrpc:'2.0',id,result:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:messages,metadata:{mimeType:MIME}}]}})}\n\n`);});});await new Promise(r=>s.listen(0,'127.0.0.1',r));return s;}
test('real SQLite journals only committed valid messages separately per bound agent',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-journal-'));let store,one,two;
 try{one=await server([create('one'),{version:'1.0',updateDataModel:{surfaceId:'same'}},update('one2')]);two=await server([create('two')]);
  store=new Store(dir);const a=store.create(),b=store.create(),config={resolve:(id,revision)=>{if(revision!=='v1')throw Error('changed');return {url:`http://127.0.0.1:${(id==='one'?one:two).address().port}/`,bearer:''};}};
  for(const [session,id] of [[a,'one'],[b,'two']])bindA2aSession({store,config,sessionId:session.id,id,revision:'v1'});
  const events=[];await sendA2aSession({store,config,sessionId:a.id,text:'hello',emit:e=>events.push(e)});
  await sendA2aSession({store,config,sessionId:b.id,text:'hello'});
  assert.deepEqual(events.filter(x=>x.type==='a2ui').map(x=>x.seq),[1,2]);assert.ok(events.some(x=>x.type==='status'&&/跳过/.test(x.text)));
  assert.deepEqual(store.get(a.id).a2uiJournal.entries.map(x=>x.message),[create('one'),update('one2')]);assert.equal(store.get(b.id).a2uiJournal.entries[0].message.createSurface.dataModel.value,'two');
  store.close();store=new Store(dir);assert.equal(store.get(a.id).a2uiJournal.seq,2);assert.equal(store.get(b.id).a2uiJournal.seq,1);
  assert.ok(store.list().every(item=>!Object.hasOwn(item,'a2uiJournal')));assert.equal(store.get(a.id).a2uiJournal.entries.length,2);
  assert.throws(()=>appendA2uiMessage({store,sessionId:a.id,binding:{id:'two',revision:'v1'},message:update('bad')}),/绑定/);
 }finally{store?.close();await Promise.all([one,two].filter(Boolean).map(s=>new Promise(r=>s.close(r))));if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-journal-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('large DataPart yields and abort prevents later journal commits',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-journal-'));let store;
 try{store=new Store(dir);const s=store.create(),config={resolve:()=>({url:'http://127.0.0.1/',bearer:''})};bindA2aSession({store,config,sessionId:s.id,id:'agent',revision:'v1'});
  const controller=new AbortController(),messages=[create('a'),...Array.from({length:499},(_,i)=>update(String(i)+'x'.repeat(3000)))],events=[];
  const transportFactory=()=>({async *stream(){yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',data:messages,metadata:{mimeType:MIME}}]};}});
  await assert.rejects(()=>sendA2aSession({store,config,sessionId:s.id,text:'test',signal:controller.signal,transportFactory,emit:e=>{if(e.type==='a2ui'){events.push(e);if(events.length===1)setTimeout(()=>controller.abort(),0);}}}),{code:'A2A_OUTCOME_UNKNOWN'});
  const before=store.get(s.id).a2uiJournal.seq;assert.ok(before>0&&before<500);assert.equal(before,events.length);await new Promise(r=>setTimeout(r,25));assert.equal(store.get(s.id).a2uiJournal.seq,before);
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-journal-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('cached replay is invalidated after failed commits and changed journal contents',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-journal-'));let store;
 try{store=new Store(dir);const s=store.create(),binding={id:'a',revision:'v1'};store.updateWithCheckpoint(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});
  appendA2uiMessage({store,sessionId:s.id,binding,message:create('first')});
  const commit=store.checkpoints.commit.bind(store.checkpoints);let fail=true;store.checkpoints.commit=(...args)=>{if(fail){fail=false;throw Error('synthetic write failure');}return commit(...args);};
  assert.throws(()=>appendA2uiMessage({store,sessionId:s.id,binding,message:update('uncommitted')}),/synthetic/);assert.equal(store.get(s.id).a2uiJournal.seq,1);
  assert.equal(appendA2uiMessage({store,sessionId:s.id,binding,message:update('accepted')}).seq,2);
  store.update(s.id,x=>{x.a2uiJournal.entries[0].message.createSurface.dataModel.value='external';x.a2uiJournal.entries[1].message.updateDataModel.value='external update';});
  assert.equal(appendA2uiMessage({store,sessionId:s.id,binding,message:update('after external')}).seq,3);assert.equal(store.get(s.id).a2uiJournal.entries[0].message.createSurface.dataModel.value,'external');
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-journal-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('authenticated structured credential fragments are neither stored nor exposed',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-journal-'));let store,s;
 try{s=await server([create('synthetic-'),update('token')]);store=new Store(dir);const session=store.create(),config={resolve:()=>({url:`http://127.0.0.1:${s.address().port}/`,bearer:'synthetic-token'})};bindA2aSession({store,config,sessionId:session.id,id:'agent',revision:'v1'});const events=[];await assert.rejects(sendA2aSession({store,config,sessionId:session.id,text:'hello',emit:e=>events.push(e)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.equal(store.get(session.id).a2uiJournal,undefined);assert.ok(!JSON.stringify(events).includes('synthetic-'));assert.equal(store.getCheckpoint(session.id).phase,'unknown');}
 finally{store?.close();if(s)await new Promise(r=>s.close(r));if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-journal-'))fs.rmSync(dir,{recursive:true,force:true});}
});
test('invalid and over-limit messages do not advance SQLite journal and stale binding is rejected',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-journal-'));let store;
 try{store=new Store(dir);const s=store.create(),binding={id:'a',revision:'v1'};store.updateWithCheckpoint(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});
  assert.equal(appendA2uiMessage({store,sessionId:s.id,binding,message:create('ok')}).seq,1);
  assert.throws(()=>appendA2uiMessage({store,sessionId:s.id,binding,message:update('x'.repeat(200001))}),{code:'A2UI_INVALID'});
  assert.throws(()=>appendA2uiMessage({store,sessionId:s.id,binding:{id:'a',revision:'v2'},message:update('bad')}),/绑定/);
  assert.equal(store.get(s.id).a2uiJournal.seq,1);assert.equal(appendA2uiMessage({store,sessionId:s.id,binding,message:update('good')}).seq,2);
  store.updateWithCheckpoint(s.id,(_s,cp)=>({...cp,phase:'cancelled'}));assert.throws(()=>appendA2uiMessage({store,sessionId:s.id,binding,message:update('late')}),/回合/);assert.equal(store.get(s.id).a2uiJournal.seq,2);
 }finally{store?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('a2ui-journal-'))fs.rmSync(dir,{recursive:true,force:true});}
});
