'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID,getCatalog}=require('../src/a2ui-catalog.cjs');
const {validateComponent}=require('../src/a2ui-catalog-validate.cjs');
const {negotiate,EXTENSION}=require('../src/a2a-agent-card.cjs');
const {Store}=require('../src/store.cjs');const {appendA2uiMessage}=require('../src/a2ui-journal.cjs');const {prepareA2uiOutbound}=require('../src/a2ui-outbound.cjs');
const {sendA2aSession}=require('../src/a2a-session-service.cjs');const http=require('node:http');
const card={capabilities:{extensions:[{uri:EXTENSION,params:{acceptsInlineCatalogs:true}}]}};
const binding={id:'agent',revision:'v1'};
const form=id=>({version:'1.0',createSurface:{surfaceId:'form',catalogId:id,sendDataModel:true,dataModel:{amount:2,date:'2026-11-26'},components:[{id:'root',component:'Column',children:['slider','date','go']},{id:'slider',component:'Slider',value:{'@path':'/amount'},min:0,max:10,steps:5},{id:'date',component:'DateTimeInput',value:{'@path':'/date'},enableDate:true},{id:'go',component:'Button',child:'label',action:{event:{name:'save',context:{amount:{'@path':'/amount'},date:{'@path':'/date'}}}}},{id:'label',component:'Text',text:'save'}]}});
test('new catalog is negotiated without changing the legacy catalog identity or schema',()=>{
 assert.notEqual(CATALOG_ID,LEGACY_CATALOG_ID);assert.equal(negotiate(card).catalogId,CATALOG_ID);assert.equal(negotiate(card,LEGACY_CATALOG_ID).catalogId,LEGACY_CATALOG_ID);
 assert.equal(Object.hasOwn(getCatalog(LEGACY_CATALOG_ID).components,'Slider'),false);assert.equal(Object.hasOwn(getCatalog().components,'Slider'),true);
 const slider=form(CATALOG_ID).createSurface.components[1];assert.equal(validateComponent(slider,CATALOG_ID),true);assert.equal(validateComponent(slider,LEGACY_CATALOG_ID),false);assert.equal(validateComponent({...slider,value:{'@path':'/__proto__/x'}},CATALOG_ID),false);
});
test('negotiated slider and date submit valid drafts, reject invalid values, and survive SQLite reopen',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'versioned-a2ui-'));let store;
 try{store=new Store(root);const s=store.create();store.updateWithCheckpoint(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});appendA2uiMessage({store,sessionId:s.id,binding,catalogId:CATALOG_ID,message:form(CATALOG_ID)});store.close();store=new Store(root);
  const journal=store.get(s.id).a2uiJournal;assert.equal(journal.catalogId,CATALOG_ID);
  const payload={seq:1,binding,model:{version:'1.0',surfaces:{form:{amount:4,date:'2028-02-29'}}},drafts:[{surfaceId:'form',generation:1,entries:[['/amount',4],['/date','2028-02-29']]}],action:{surfaceId:'form',sourceComponentId:'go',name:'save',timestamp:'2026-11-26T00:00:00.000Z',context:{amount:4,date:'2028-02-29'},userMessage:''},submitted:{surfaceId:'form',generation:1,entries:[['/amount',4],['/date','2028-02-29']]}};
  const result=prepareA2uiOutbound({sessionId:s.id,binding,journal,payload});assert.equal(result.action.action.context.amount,4);assert.equal(result.action.action.context.date,'2028-02-29');
  for(const [i,v] of [[0,5],[1,'2027-02-29']]){const bad=structuredClone(payload);bad.drafts[0].entries[i][1]=v;bad.submitted.entries[i][1]=v;bad.model.surfaces.form[i?'date':'amount']=v;bad.action.context[i?'date':'amount']=v;assert.throws(()=>prepareA2uiOutbound({sessionId:s.id,binding,journal,payload:bad}),/草稿值/);}
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('versioned-a2ui-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('legacy journal remains legacy after reopen and rejects new components',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'versioned-a2ui-'));let store;
 try{store=new Store(root);const s=store.create();store.updateWithCheckpoint(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});appendA2uiMessage({store,sessionId:s.id,binding,catalogId:LEGACY_CATALOG_ID,message:{version:'1.0',createSurface:{surfaceId:'old',catalogId:LEGACY_CATALOG_ID,components:[{id:'root',component:'Text',text:'old'}]}}});store.close();store=new Store(root);assert.equal(store.get(s.id).a2uiJournal.catalogId,LEGACY_CATALOG_ID);assert.throws(()=>appendA2uiMessage({store,sessionId:s.id,binding,catalogId:LEGACY_CATALOG_ID,message:{version:'1.0',updateComponents:{surfaceId:'old',components:[{id:'slider',component:'Slider',value:{'@path':'/x'}}]}}}),{code:'A2UI_INVALID'});assert.equal(store.get(s.id).a2uiJournal.seq,1);
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('versioned-a2ui-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('legacy session continues negotiating its original catalog after restart',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'versioned-a2ui-'));let store,server;
 try{let offer;server=http.createServer((req,res)=>{if(req.method==='GET')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(card));let raw='';req.on('data',x=>raw+=x);req.on('end',()=>{const body=JSON.parse(raw);offer=body.params.message.metadata.a2uiRendererCapabilities;res.writeHead(200,{'content-type':'text/event-stream'}).end(`data: ${JSON.stringify({jsonrpc:'2.0',id:body.id,result:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]}})}\n\n`);});});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  store=new Store(root);const s=store.create(),message={version:'1.0',createSurface:{surfaceId:'old',catalogId:LEGACY_CATALOG_ID,components:[{id:'root',component:'Text',text:'old'}]}};store.update(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;x.a2uiJournal={version:1,binding,catalogId:LEGACY_CATALOG_ID,seq:1,entries:[{seq:1,message}]};});store.close();store=new Store(root);
  await sendA2aSession({store,config:{resolve:()=>({url,bearer:'',cardUrl:url+'card'})},sessionId:s.id,text:'hello'});assert.deepEqual(offer['1.0'].supportedCatalogIds,[LEGACY_CATALOG_ID]);assert.equal(offer['1.0'].inlineCatalogs[0].catalogId,LEGACY_CATALOG_ID);assert.equal(store.get(s.id).a2uiJournal.catalogId,LEGACY_CATALOG_ID);
 }finally{store?.close();if(server)await new Promise(r=>server.close(r));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('versioned-a2ui-'))fs.rmSync(root,{recursive:true,force:true});}
});
test('second generation session retains its catalog through SQLite reopen and real negotiation',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'versioned-a2ui-'));let store,server;
 try{let offer;server=http.createServer((req,res)=>{if(req.method==='GET')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(card));let raw='';req.on('data',x=>raw+=x);req.on('end',()=>{const body=JSON.parse(raw);offer=body.params.message.metadata.a2uiRendererCapabilities;res.writeHead(200,{'content-type':'text/event-stream'}).end(`data: ${JSON.stringify({jsonrpc:'2.0',id:body.id,result:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]}})}\n\n`);});});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  store=new Store(root);const s=store.create(),message=form(FORM_CATALOG_ID);message.createSurface.sendDataModel=false;store.update(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;x.a2uiJournal={version:1,binding,catalogId:FORM_CATALOG_ID,seq:1,entries:[{seq:1,message}]};});store.close();store=new Store(root);
  await sendA2aSession({store,config:{resolve:()=>({url,bearer:'',cardUrl:url+'card'})},sessionId:s.id,text:'hello'});assert.deepEqual(offer['1.0'].supportedCatalogIds,[FORM_CATALOG_ID]);assert.equal(offer['1.0'].inlineCatalogs[0].catalogId,FORM_CATALOG_ID);assert.equal(store.get(s.id).a2uiJournal.catalogId,FORM_CATALOG_ID);
 }finally{store?.close();if(server)await new Promise(r=>server.close(r));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('versioned-a2ui-'))fs.rmSync(root,{recursive:true,force:true});}
});

test('third generation session retains its catalog through SQLite reopen and real negotiation',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'versioned-a2ui-'));let store,server;
 try{let offer;server=http.createServer((req,res)=>{if(req.method==='GET')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(card));let raw='';req.on('data',x=>raw+=x);req.on('end',()=>{const body=JSON.parse(raw);offer=body.params.message.metadata.a2uiRendererCapabilities;res.writeHead(200,{'content-type':'text/event-stream'}).end(`data: ${JSON.stringify({jsonrpc:'2.0',id:body.id,result:{kind:'message',role:'agent',messageId:'m',parts:[{kind:'text',text:'ok'}]}})}\n\n`);});});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  store=new Store(root);const s=store.create(),message=form(CHOICE_CATALOG_ID);message.createSurface.sendDataModel=false;store.update(s.id,x=>{x.engine='a2a';x.a2aBinding=binding;x.a2uiJournal={version:1,binding,catalogId:CHOICE_CATALOG_ID,seq:1,entries:[{seq:1,message}]};});store.close();store=new Store(root);
  await sendA2aSession({store,config:{resolve:()=>({url,bearer:'',cardUrl:url+'card'})},sessionId:s.id,text:'hello'});assert.deepEqual(offer['1.0'].supportedCatalogIds,[CHOICE_CATALOG_ID]);assert.equal(offer['1.0'].inlineCatalogs[0].catalogId,CHOICE_CATALOG_ID);assert.equal(store.get(s.id).a2uiJournal.catalogId,CHOICE_CATALOG_ID);
 }finally{store?.close();if(server)await new Promise(r=>server.close(r));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('versioned-a2ui-'))fs.rmSync(root,{recursive:true,force:true});}
});
