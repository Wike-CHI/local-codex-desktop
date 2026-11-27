'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');const {bindA2aSession,sendA2aSession}=require('../src/a2a-session-service.cjs');
const {CATALOG_ID}=require('../src/a2ui-catalog.cjs');const {EXTENSION}=require('../src/a2a-agent-card.cjs');
const {appendA2uiMessage}=require('../src/a2ui-journal.cjs');
const {prepareA2uiOutbound}=require('../src/a2ui-outbound.cjs');
const {validateStructuredRequest}=require('../src/a2ui-main-bridge.cjs');
test('negotiated catalog is bound to persisted journal and only valid components are accepted',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-negotiated-'));let store,server,auth=false,offers=[];
 try{server=http.createServer((req,res)=>{if(req.method==='GET'){auth=!!req.headers.authorization;res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({capabilities:{extensions:[{uri:EXTENSION,params:{acceptsInlineCatalogs:true}}]}}));}let body='';req.on('data',x=>body+=x);req.on('end',()=>{const q=JSON.parse(body);offers.push(q.params.message.metadata.a2uiRendererCapabilities);const messages=[{version:'1.0',createSurface:{surfaceId:'s',catalogId:CATALOG_ID,dataModel:{},components:[{id:'root',component:'Text',text:'ok'}]}},{version:'1.0',updateComponents:{surfaceId:'s',components:[{id:'bad',component:'TextField',value:{'@path':'/__proto__/x'}}]}},{version:'1.0',updateComponents:{surfaceId:'s',components:[{id:'good',component:'Text',text:'yes'}]}}];res.writeHead(200,{'content-type':'text/event-stream'});res.end(`data: ${JSON.stringify({jsonrpc:'2.0',id:q.id,result:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:messages}]}})}\n\n`);});});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  const config={resolve:()=>({url,bearer:'',cardUrl:url+'card'})};store=new Store(root);const session=store.create();bindA2aSession({store,config,sessionId:session.id,id:'agent',revision:'v1'});await sendA2aSession({store,config,sessionId:session.id,text:'hello'});
  assert.equal(auth,false);assert.deepEqual(offers[0]['1.0'].supportedCatalogIds,[CATALOG_ID]);assert.equal(offers[0]['1.0'].inlineCatalogs[0].catalogId,CATALOG_ID);let j=store.get(session.id).a2uiJournal;assert.equal(j.catalogId,CATALOG_ID);assert.equal(j.seq,2);assert.equal(j.entries[1].message.updateComponents.components[0].id,'good');store.close();store=new Store(root);j=store.get(session.id).a2uiJournal;assert.equal(j.catalogId,CATALOG_ID);assert.equal(j.seq,2);
 }finally{store?.close();if(server)await new Promise(r=>server.close(r));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-negotiated-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('malformed journals cannot be overwritten and invalid catalog overrides are rejected',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-negotiated-'));let store;
 try{store=new Store(root);const session=store.create(),binding={id:'a',revision:'v1'};store.updateWithCheckpoint(session.id,s=>{s.engine='a2a';s.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});
  const create={version:'1.0',createSurface:{surfaceId:'s',catalogId:CATALOG_ID,components:[{id:'root',component:'Text',text:'ok'}]}};
  for(const bad of [null,false,[],0,'']){store.update(session.id,s=>{s.a2uiJournal=bad;});store.close();store=new Store(root);assert.throws(()=>appendA2uiMessage({store,sessionId:session.id,binding,message:create,catalogId:CATALOG_ID}),/记录/);assert.deepEqual(store.get(session.id).a2uiJournal,bad);}
  store.update(session.id,s=>{delete s.a2uiJournal;});assert.equal(appendA2uiMessage({store,sessionId:session.id,binding,message:create,catalogId:CATALOG_ID}).seq,1);
  for(const bad of ['',null,12,'urn:wrong']){const message={version:'1.0',updateComponents:{surfaceId:'s',components:[{id:'x',component:'Text',text:'x','@catalogId':bad}]}};assert.throws(()=>appendA2uiMessage({store,sessionId:session.id,binding,message,catalogId:CATALOG_ID}),{code:'A2UI_INVALID'});assert.equal(store.get(session.id).a2uiJournal.seq,1);}
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-negotiated-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('journal corruption observed after dispatch is never replaced or broadcast',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-negotiated-'));let store;
 try{store=new Store(root);const session=store.create(),config={resolve:()=>({url:'http://127.0.0.1/',bearer:''})};bindA2aSession({store,config,sessionId:session.id,id:'a',revision:'v1'});const events=[];
  const transportFactory=()=>({async *stream(){store.update(session.id,s=>{s.a2uiJournal=null;});yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:[{version:'1.0',createSurface:{surfaceId:'s',components:[]}}]}]};}});
  await assert.rejects(()=>sendA2aSession({store,config,sessionId:session.id,text:'hello',transportFactory,emit:e=>events.push(e)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.equal(store.get(session.id).a2uiJournal,null);assert.equal(events.some(e=>e.type==='a2ui'),false);
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-negotiated-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('catalogId corruption is not treated as an absent legacy field',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-negotiated-'));let store;
 try{store=new Store(root);const s=store.create(),binding={id:'a',revision:'v1'};store.updateWithCheckpoint(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});
  const first={version:'1.0',createSurface:{surfaceId:'s',components:[]}},next={version:'1.0',updateDataModel:{surfaceId:'s',path:'/x',value:'v'}};
  assert.equal(appendA2uiMessage({store,sessionId:s.id,binding,message:first}).seq,1);
  for(const bad of [null,'',false,0,[],{},'unknown']){store.update(s.id,x=>{x.a2uiJournal.catalogId=bad;});store.close();store=new Store(root);assert.throws(()=>appendA2uiMessage({store,sessionId:s.id,binding,message:next}),/目录/);assert.deepEqual(store.get(s.id).a2uiJournal.catalogId,bad);assert.equal(store.get(s.id).a2uiJournal.seq,1);}
  store.update(s.id,x=>{delete x.a2uiJournal.catalogId;});assert.equal(appendA2uiMessage({store,sessionId:s.id,binding,message:next}).seq,2);
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-negotiated-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('corrupt catalog ids fail closed before service or bridge dispatch after SQLite reopen',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-negotiated-'));let store;let sent=0;
 try{store=new Store(root);const session=store.create(),binding={id:'a',revision:'v1'},config={resolve:()=>({url:'http://127.0.0.1/',bearer:''})};bindA2aSession({store,config,sessionId:session.id,...binding});
  const payload={seq:0,binding,model:{version:'1.0',surfaces:{}},drafts:[]};
  for(const bad of [null,false,'']){store.update(session.id,s=>{s.a2uiJournal={version:1,binding,seq:0,entries:[],catalogId:bad};});store.close();store=new Store(root);
   const current=store.get(session.id);assert.throws(()=>prepareA2uiOutbound({sessionId:session.id,binding,journal:current.a2uiJournal,payload}),/目录/);assert.throws(()=>validateStructuredRequest({sessionId:session.id,session:current,config,payload}),/目录/);
   await assert.rejects(sendA2aSession({store,config,sessionId:session.id,text:'hello',transportFactory:()=>({async *stream(){sent++;}})}),/目录/);assert.equal(sent,0);assert.equal(store.get(session.id).messages.length,0);assert.equal(store.get(session.id).a2uiJournal.catalogId,bad);
  }
  store.update(session.id,s=>{delete s.a2uiJournal.catalogId;});const current=store.get(session.id);assert.deepEqual(JSON.parse(JSON.stringify(prepareA2uiOutbound({sessionId:session.id,binding,journal:current.a2uiJournal,payload}).snapshot)),{version:'1.0',surfaces:{}});
  const transportFactory=()=>({async *stream(){sent++;yield {kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]};}});await sendA2aSession({store,config,sessionId:session.id,text:'hello',transportFactory});assert.equal(sent,1);
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-negotiated-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('registered catalog is advertised without inline; no common catalog stays text-only',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-negotiated-'));let store,server;const seen=[];
 try{server=http.createServer((req,res)=>{if(req.method==='GET'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({capabilities:{extensions:[{uri:EXTENSION,params:req.url==='/registered'?{supportedCatalogIds:[CATALOG_ID]}:{}}]}}));}let body='';req.on('data',x=>body+=x);req.on('end',()=>{const q=JSON.parse(body);seen.push(q.params.message.metadata.a2uiRendererCapabilities);res.writeHead(200,{'content-type':'text/event-stream'});res.end(`data: ${JSON.stringify({jsonrpc:'2.0',id:q.id,result:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'hello'},{kind:'data',metadata:{mimeType:'application/a2ui+json'},data:[{version:'1.0',createSurface:{surfaceId:'s',catalogId:CATALOG_ID,components:[]}}]}]}})}\n\n`);});});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  store=new Store(root);const a=store.create(),b=store.create(),config={resolve:id=>({url,bearer:'',cardUrl:url+(id==='registered'?'registered':'none')})};bindA2aSession({store,config,sessionId:a.id,id:'registered',revision:'v1'});bindA2aSession({store,config,sessionId:b.id,id:'none',revision:'v1'});await sendA2aSession({store,config,sessionId:a.id,text:'one'});const events=[];await sendA2aSession({store,config,sessionId:b.id,text:'two',emit:e=>events.push(e)});
  assert.deepEqual(seen[0]['1.0'].supportedCatalogIds,[CATALOG_ID]);assert.equal(seen[0]['1.0'].inlineCatalogs,undefined);assert.deepEqual(seen[1]['1.0'].supportedCatalogIds,[]);assert.equal(store.get(a.id).a2uiJournal.catalogId,CATALOG_ID);assert.equal(store.get(b.id).a2uiJournal,undefined);assert.equal(store.get(b.id).messages.at(-1).content,'hello');assert.ok(events.some(e=>e.type==='status'&&/structured content skipped/.test(e.text)));
 }finally{store?.close();if(server)await new Promise(r=>server.close(r));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-negotiated-'))fs.rmSync(root,{recursive:true,force:true});}
});
