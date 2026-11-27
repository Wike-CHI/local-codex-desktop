'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
const {bindA2aSession,sendA2aSession}=require('../src/a2a-session-service.cjs');
const {MIME}=require('../src/a2a-transport.cjs');

test('ordinary chat after non-sync surfaces sends no model, while active sync and corrupt journal block it',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-nonsync-'));let store;
 try{
  store=new Store(root);const config={resolve:()=>({url:'http://127.0.0.1/',bearer:''})};let calls=0,secondInput;
  const create=sync=>({version:'1.0',createSurface:{surfaceId:'form',sendDataModel:sync,dataModel:{private:'local'},components:[]}});
  const transportFactory=()=>({async *stream(input){calls++;if(calls===1)yield {kind:'message',role:'agent',messageId:'m1',parts:[{kind:'data',metadata:{mimeType:MIME},data:[create(false)]}]};else{secondInput=input;yield {kind:'message',role:'agent',messageId:'m2',parts:[{kind:'text',text:'ok'}]};}}});
  const session=store.create();bindA2aSession({store,config,sessionId:session.id,id:'agent',revision:'v1'});
  await sendA2aSession({store,config,sessionId:session.id,text:'first',transportFactory});
  await sendA2aSession({store,config,sessionId:session.id,text:'second',transportFactory});
  assert.equal(calls,2);assert.equal(secondInput.text,'second');assert.ok(!JSON.stringify(secondInput).includes('local'));
  store.update(session.id,s=>{s.a2uiJournal.entries.push({seq:2,message:{version:'1.0',deleteSurface:{surfaceId:'form'}}},{seq:3,message:create(true)});s.a2uiJournal.seq=3;});
  await assert.rejects(sendA2aSession({store,config,sessionId:session.id,text:'blocked',transportFactory}),/同步/);assert.equal(calls,2);
  store.update(session.id,s=>{s.a2uiJournal.entries[0].seq=7;});
  await assert.rejects(sendA2aSession({store,config,sessionId:session.id,text:'blocked',transportFactory}),/顺序|历史/);assert.equal(calls,2);
  for(const invalid of [null,[],false,0,'bad']){store.update(session.id,s=>{s.a2uiJournal=invalid;});store.close();store=new Store(root);await assert.rejects(sendA2aSession({store,config,sessionId:session.id,text:'blocked',transportFactory}),/历史/);assert.equal(calls,2);}
 }finally{store?.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('a2ui-nonsync-'))fs.rmSync(root,{recursive:true,force:true});}
});
