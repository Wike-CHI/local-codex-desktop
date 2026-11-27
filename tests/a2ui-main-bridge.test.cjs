'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateStructuredRequest}=require('../src/a2ui-main-bridge.cjs');
const binding={id:'agent-a',revision:'rev-1'};
const message={version:'1.0',createSurface:{surfaceId:'card',sendDataModel:true,dataModel:{name:'old'},components:[{id:'root',component:'Column',children:['input','go']},{id:'input',component:'TextField',value:{'@path':'/name'}},{id:'go',component:'Button',action:{event:{name:'submit',context:{name:{'@path':'/name'}}}}}]}};
const session={engine:'a2a',a2aBinding:binding,a2uiJournal:{version:1,binding,seq:1,entries:[{seq:1,message}]}};
const sample=()=>({seq:1,binding:{...binding},model:{version:'1.0',surfaces:{card:{name:'new'}}},drafts:[{surfaceId:'card',generation:1,entries:[['/name','new']]}],action:{surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}},submitted:{surfaceId:'card',generation:1,entries:[['/name','new']]}});
test('structured IPC validation binds to privileged session and reconstitutes encrypted draft shape',()=>{
 const calls=[],config={resolve:(id,revision)=>calls.push([id,revision])},payload=sample();
 const result=validateStructuredRequest({sessionId:'s',session,config,payload});
 assert.deepEqual(calls,[['agent-a','rev-1']]);assert.deepEqual(result.dirty,[['card',[[1,[['/name','new']]]]]]);assert.equal(result.hasAction,true);
 payload.drafts[0].entries[0][1]='modified';assert.equal(result.structured.drafts[0].entries[0][1],'new');
});
test('structured IPC rejects extra routing, stale binding, forged data and unmatched submission',()=>{
 const config={resolve(){}};const check=payload=>validateStructuredRequest({sessionId:'s',session,config,payload});
 assert.throws(()=>check({...sample(),url:'https://evil.invalid'}),/格式无效/);
 assert.throws(()=>check({...sample(),binding:{id:'other',revision:'rev-1'}}),/绑定已变化/);
 const fake=sample();fake.model.surfaces.other={secret:'x'};assert.throws(()=>check(fake),/数据模型已变化/);
 const missing=sample();delete missing.submitted;assert.throws(()=>check(missing),/提交快照/);
 const bad=sample();bad.submitted.entries[0][1]='tampered';assert.throws(()=>check(bad),/草稿已更改/);
 assert.throws(()=>validateStructuredRequest({sessionId:'s',session,config:{resolve(){throw Error('changed');}},payload:sample()}),/changed/);
});
