'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
const {prepareA2uiBatch}=require('../src/a2ui-journal.cjs');
test('journal batch commits valid messages with checkpoint in one transaction',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-auth-batch-'));let store;
 try{store=new Store(root);const session=store.create(),binding={id:'connection',revision:'revision'};store.updateWithCheckpoint(session.id,s=>{s.engine='a2a';s.a2aBinding=binding;return {kind:'a2a-turn',phase:'running',binding};});
  const create={version:'1.0',createSurface:{surfaceId:'s',dataModel:{name:'old'},components:[]}},invalid={version:'1.0',updateDataModel:{surfaceId:'missing',value:{}}},update={version:'1.0',updateDataModel:{surfaceId:'s',path:'/name',value:'new'}};let result;
  result=await prepareA2uiBatch({session:store.get(session.id),checkpoint:store.getCheckpoint(session.id),sessionId:session.id,binding,messages:[create,invalid,update]});
  store.updateWithCheckpoint(session.id,(s,cp)=>{assert.equal(JSON.stringify(cp),result.baseCheckpointJson);s.a2uiJournal=JSON.parse(result.journalJson);return {...cp,phase:'completed'};});
  assert.equal(result.accepted,2);assert.equal(result.invalid,1);store.close();store=new Store(root);assert.equal(store.get(session.id).a2uiJournal.seq,2);assert.equal(store.getCheckpoint(session.id).phase,'completed');
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
