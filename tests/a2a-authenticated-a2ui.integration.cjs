'use strict';

// Integration preparation for authenticated A2UI. These tests use local
// servers and synthetic credentials only; no host credentials are inherited
// by a subprocess, because none is launched.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {Store}=require('../src/store.cjs');
const {bindA2aSession,sendA2aSession}=require('../src/a2a-session-service.cjs');

function removeFixture(root){
 const parent=fs.realpathSync(os.tmpdir()),resolved=fs.realpathSync(root);
 if(path.dirname(resolved)!==parent||!path.basename(resolved).startsWith('a2a-auth-a2ui-fixture-'))throw Error('invalid fixture directory');
 fs.rmSync(resolved,{recursive:true,force:true});
}
function encryptedDraft(value){
 // Synthetic fixture cipher. This is not a test of Electron safeStorage.
 const key=crypto.randomBytes(32),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
 const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
}
async function agent(expected,reply){
 const calls=[];
 const server=http.createServer((req,res)=>{
  if(req.method!=='POST'||req.url!=='/rpc'){res.writeHead(404);res.end();return;}
  let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;});
  req.on('end',()=>{try{
   const request=JSON.parse(body),valid=req.headers.authorization===`Bearer ${expected}`;
   calls.push({valid,request});
   if(!valid||request.jsonrpc!=='2.0'||request.method!=='message/stream'||request.params?.message?.kind!=='message') {res.writeHead(400);res.end();return;}
   res.writeHead(200,{'content-type':'text/event-stream'});
   const result={kind:'message',role:'agent',messageId:crypto.randomUUID(),parts:reply};
   res.end(`data: ${JSON.stringify({jsonrpc:'2.0',id:request.id,result})}\n\n`);
  }catch{res.writeHead(400);res.end();}});
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {url:`http://127.0.0.1:${server.address().port}/rpc`,calls,close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
function noPlaintext(root,secret){
 for(const name of ['sessions.sqlite3','sessions.sqlite3-wal','sessions.sqlite3-shm']){
  const file=path.join(root,name);if(fs.existsSync(file))assert.equal(fs.readFileSync(file).includes(Buffer.from(secret)),false,`fixture marker appeared in ${name}`);
 }
}

test('two local authenticated agents keep credentials separate and retain encrypted fixture draft',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store,a,b;
 const keyA='fixture-bearer-alpha-8472',keyB='fixture-bearer-beta-6051',privateDraft='fixture-private-draft-9731';
 try{
  a=await agent(keyA,[{kind:'text',text:'first agent'}]);b=await agent(keyB,[{kind:'text',text:'second agent'}]);
  store=new Store(root);const first=store.create(),second=store.create();
  const configs={alpha:{url:a.url,bearer:keyA},beta:{url:b.url,bearer:keyB}};
  const config={resolve(id,revision){if(revision!=='r1'||!configs[id])throw Error('invalid binding');return configs[id];}};
  bindA2aSession({store,config,sessionId:first.id,id:'alpha',revision:'r1'});
  bindA2aSession({store,config,sessionId:second.id,id:'beta',revision:'r1'});
  const encrypted=encryptedDraft(privateDraft);
  store.update(first.id,s=>{s.fixtureEncryptedDraft=encrypted;});
  const events=[];
  await sendA2aSession({store,config,sessionId:first.id,text:'first question',emit:event=>events.push(event)});
  await sendA2aSession({store,config,sessionId:second.id,text:'second question',emit:event=>events.push(event)});
  assert.equal(a.calls.length,1);assert.equal(b.calls.length,1);
  assert.ok(a.calls[0].valid&&b.calls[0].valid);
  assert.equal(a.calls[0].request.params.message.parts[0].text,'first question');
  assert.equal(b.calls[0].request.params.message.parts[0].text,'second question');
  assert.ok(!JSON.stringify(events).includes(keyA)&&!JSON.stringify(events).includes(keyB));
  noPlaintext(root,privateDraft);noPlaintext(root,keyA);noPlaintext(root,keyB);
  store.close();store=new Store(root);
  assert.equal(store.get(first.id).fixtureEncryptedDraft,encrypted);
  assert.equal(store.getCheckpoint(first.id).phase,'completed');
  assert.equal(store.getCheckpoint(second.id).phase,'completed');
 }finally{store?.close();if(a)await a.close();if(b)await b.close();removeFixture(root);}
});

// Enable only when authenticated structured A2UI is connected through the
// service. Add real assertions against recorded HTTP bodies and SQLite; an
// unimplemented transport must never be counted as passing these requirements.

test('authenticated action sends standard metadata and commits the selected path',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store,a;const key='synthetic-action-1093';
 try{a=await agent(key,[{kind:'text',text:'ok'}]);store=new Store(root);const s=store.create(),binding={id:'a',revision:'r'},config={resolve(){return {url:a.url,bearer:key};}};bindA2aSession({store,config,sessionId:s.id,...binding});
 const create={version:'1.0',createSurface:{surfaceId:'form',sendDataModel:true,dataModel:{name:'old'},components:[{id:'root',component:'Column',children:['input','button']},{id:'input',component:'TextField',value:{'@path':'/name'}},{id:'button',component:'Button',action:{event:{name:'save',context:{name:{'@path':'/name'}}}}}]}};
 const draft={id:'draft',kind:'a2ui',a2uiDirtyEncrypted:encryptedDraft('new'),status:'safe'};store.update(s.id,x=>{x.a2uiJournal={version:1,binding,seq:1,entries:[{seq:1,message:create}]};x.prestartDrafts=[draft];});
 const structured={seq:1,binding,model:{version:'1.0',surfaces:{form:{name:'new'}}},drafts:[{surfaceId:'form',generation:1,entries:[['/name','new']]}],action:{surfaceId:'form',sourceComponentId:'button',name:'save',timestamp:'2026-11-26T00:00:00Z',context:{name:'new'}},submitted:{surfaceId:'form',generation:1,entries:[['/name','new']]}};
 await sendA2aSession({store,config,sessionId:s.id,text:'',structured,preparedDraft:{draftId:draft.id,snapshot:JSON.stringify(draft),settle:()=>null}});
 const message=a.calls[0].request.params.message;assert.deepEqual(message.metadata.a2uiRendererDataModel,structured.model);assert.equal(message.parts[0].metadata.mimeType,'application/a2ui+json');assert.equal(message.parts[0].data[0].action.name,'save');assert.equal(store.get(s.id).a2uiJournal.entries[1].message.updateDataModel.value,'new');assert.equal(store.getCheckpoint(s.id).phase,'completed');noPlaintext(root,key);
 }finally{store?.close();if(a)await a.close();removeFixture(root);}
});

test('authenticated structured messages are committed before delivery and retained across restart',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store,a,b;const ka='synthetic-alpha-491',kb='synthetic-beta-792';
 try{
  const surface=value=>({version:'1.0',createSurface:{surfaceId:'same',sendDataModel:true,dataModel:{value},components:[]}});
  const part=value=>({kind:'data',metadata:{mimeType:'application/a2ui+json'},data:[surface(value)]});
  a=await agent(ka,[part('alpha')]);b=await agent(kb,[part('beta')]);store=new Store(root);const first=store.create(),second=store.create();
  const configs={a:{url:a.url,bearer:ka},b:{url:b.url,bearer:kb}},config={resolve(id,revision){if(revision!=='r'||!configs[id])throw Error('invalid binding');return configs[id];}};
  bindA2aSession({store,config,sessionId:first.id,id:'a',revision:'r'});bindA2aSession({store,config,sessionId:second.id,id:'b',revision:'r'});
  for(const id of [first.id,second.id])await sendA2aSession({store,config,sessionId:id,text:'show form',emit:event=>{if(event.type==='a2ui'){assert.equal(store.getCheckpoint(id).phase,'completed');assert.equal(store.get(id).a2uiJournal.seq,event.seq);}}});
  assert.equal(store.get(first.id).a2uiJournal.entries[0].message.createSurface.dataModel.value,'alpha');assert.equal(store.get(second.id).a2uiJournal.entries[0].message.createSurface.dataModel.value,'beta');
  noPlaintext(root,ka);noPlaintext(root,kb);store.close();store=new Store(root);assert.equal(store.get(first.id).a2uiJournal.seq,1);assert.equal(store.get(second.id).a2uiJournal.seq,1);
 }finally{store?.close();if(a)await a.close();if(b)await b.close();removeFixture(root);}
});

test('authenticated structured credential fragments never reach UI or journal',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store,a;const key='synthetic-fragment-4961',seen=[];
 try{const messages=[{version:'1.0',createSurface:{surfaceId:'s',dataModel:{part:key.slice(10)},components:[]}}];a=await agent(key,[{kind:'text',text:key.slice(0,10)},{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:messages}]);store=new Store(root);const session=store.create(),config={resolve(){return {url:a.url,bearer:key};}};bindA2aSession({store,config,sessionId:session.id,id:'a',revision:'r'});
  await assert.rejects(sendA2aSession({store,config,sessionId:session.id,text:'show',emit:event=>seen.push(event)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.equal(store.getCheckpoint(session.id).phase,'unknown');assert.equal(store.get(session.id).a2uiJournal,undefined);assert.ok(!JSON.stringify(seen).includes(key));noPlaintext(root,key);
 }finally{store?.close();if(a)await a.close();removeFixture(root);}
});

test('authenticated cancellation and changed revision retain draft without publishing buffered form',async()=>{
 for(const mode of ['cancel','revision']){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store;const key='synthetic-hold-2971',events=[];
  try{store=new Store(root);const s=store.create(),binding={id:'agent',revision:'r'},draft={id:'d',kind:'text',text:'question',attachments:[],status:'safe'};let valid=true,release;const arrived=new Promise(resolve=>{release=resolve;});const controller=new AbortController(),config={resolve(){if(!valid)throw Error('changed');return {url:'http://127.0.0.1/',bearer:key};}};
   bindA2aSession({store,config,sessionId:s.id,...binding});store.update(s.id,x=>{x.prestartDrafts=[draft];});
   const transportFactory=()=>({async *stream(){yield {kind:'status-update',contextId:'ctx',taskId:'task',final:false,status:{state:'working',message:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:[{version:'1.0',createSurface:{surfaceId:'form',dataModel:{name:'ok'},components:[]}}]}]}}};release();await new Promise((resolve,reject)=>{if(controller.signal.aborted)return reject(Error('stopped'));controller.signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true});});}});
   const promise=sendA2aSession({store,config,sessionId:s.id,text:'question',signal:controller.signal,preparedDraft:{draftId:'d',snapshot:JSON.stringify(draft)},transportFactory,emit:e=>events.push(e)});await arrived;if(mode==='revision')valid=false;controller.abort();await assert.rejects(promise,{code:'A2A_OUTCOME_UNKNOWN'});
   assert.equal(store.get(s.id).a2uiJournal,undefined);assert.equal(store.get(s.id).prestartDrafts[0].status,'uncertain');assert.equal(store.getCheckpoint(s.id).phase,'unknown');assert.ok(!events.some(e=>e.type==='a2ui'));noPlaintext(root,key);store.close();store=new Store(root);assert.equal(store.getCheckpoint(s.id).phase,'unknown');
  }finally{store?.close();removeFixture(root);}
 }
});

test('authenticated form commit failure preserves unknown checkpoint across SQLite reopen',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store,a;const key='synthetic-commit-831',events=[];
 try{a=await agent(key,[{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:[{version:'1.0',createSurface:{surfaceId:'s',dataModel:{name:'safe'},components:[]}}]}]);store=new Store(root);const s=store.create(),binding={id:'a',revision:'r'},draft={id:'d',kind:'text',text:'question',attachments:[],status:'safe'},config={resolve(){return {url:a.url,bearer:key};}};bindA2aSession({store,config,sessionId:s.id,...binding});store.update(s.id,x=>{x.prestartDrafts=[draft];});
  const original=store.updateWithCheckpoint.bind(store);let writes=0;store.updateWithCheckpoint=(id,fn)=>{if(++writes===2)throw Error('synthetic write failure');return original(id,fn);};
  await assert.rejects(sendA2aSession({store,config,sessionId:s.id,text:'question',preparedDraft:{draftId:'d',snapshot:JSON.stringify(draft)},emit:e=>events.push(e)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.equal(store.getCheckpoint(s.id).phase,'unknown');assert.equal(store.get(s.id).a2uiJournal,undefined);assert.equal(store.get(s.id).prestartDrafts[0].status,'uncertain');assert.ok(!events.some(e=>e.type==='a2ui'));noPlaintext(root,key);
  store.close();store=new Store(root);await assert.rejects(sendA2aSession({store,config,sessionId:s.id,text:'retry'}),{code:'A2A_OUTCOME_UNKNOWN'});assert.equal(a.calls.length,1);
 }finally{store?.close();if(a)await a.close();removeFixture(root);}
});

test('large mixed authenticated batch can abort or detect a journal race before atomic commit',async()=>{
 for(const mode of ['success','cancel','race']){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-auth-a2ui-fixture-'));let store;const key='synthetic-mixed-bearer-374626',events=[];
  try{
   store=new Store(root);const s=store.create(),binding={id:'agent',revision:'r'},controller=new AbortController(),draft={id:'d',kind:'text',text:'question',attachments:[],status:'safe'},config={resolve(){return {url:'http://127.0.0.1/',bearer:key};}};
   bindA2aSession({store,config,sessionId:s.id,...binding});store.update(s.id,x=>{x.prestartDrafts=[draft];});
   const messages=[{version:'1.0',createSurface:{surfaceId:'form',dataModel:{value:''},components:[]}}];
   for(let i=0;i<499;i++)messages.push({version:'1.0',updateDataModel:{surfaceId:i%2?'missing':'form',path:'/value',value:'x'.repeat(3000)}});
   const transportFactory=()=>({async *stream(){
    if(mode!=='success')setImmediate(()=>{if(mode==='cancel')controller.abort();else store.update(s.id,x=>{x.a2uiJournal={version:1,binding,seq:0,entries:[]};});});
    yield {kind:'message',role:'agent',messageId:'mixed',parts:[{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:messages}]};
   }});
   const promise=sendA2aSession({store,config,sessionId:s.id,text:'question',signal:controller.signal,preparedDraft:{draftId:'d',snapshot:JSON.stringify(draft)},transportFactory,emit:e=>events.push(e)});
   if(mode==='success'){
    await promise;assert.equal(store.get(s.id).a2uiJournal.seq,251);assert.equal(store.getCheckpoint(s.id).phase,'completed');assert.equal(events.filter(e=>e.type==='a2ui').length,251);
   }else{
    await assert.rejects(promise,{code:'A2A_OUTCOME_UNKNOWN'});assert.equal(store.getCheckpoint(s.id).phase,'unknown');assert.equal(store.get(s.id).prestartDrafts[0].status,'uncertain');assert.equal(events.filter(e=>e.type==='a2ui').length,0);
    if(mode==='race')assert.equal(store.get(s.id).a2uiJournal.seq,0);else assert.equal(store.get(s.id).a2uiJournal,undefined);
   }
   noPlaintext(root,key);store.close();store=new Store(root);assert.equal(store.getCheckpoint(s.id).phase,mode==='success'?'completed':'unknown');
  }finally{store?.close();removeFixture(root);}
 }
});
