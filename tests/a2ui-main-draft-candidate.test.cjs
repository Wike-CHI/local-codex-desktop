'use strict';
// Exercises the candidate request parser with its gate enabled only in this
// isolated VM. The production switch remains closed pending full review.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync(require.resolve('../src/main.cjs'),'utf8');
const start=source.indexOf('  function draftRequest(payload){'),end=source.indexOf('  function prepareRecoveryDraft(payload){',start);
assert.ok(start>=0&&end>start);
const binding={id:'agent-a',revision:'rev-1'};
const message={version:'1.0',createSurface:{surfaceId:'card',sendDataModel:true,dataModel:{name:'old'},components:[{id:'root',component:'Column',children:['input','go']},{id:'input',component:'TextField',value:{'@path':'/name'}},{id:'go',component:'Button',action:{event:{name:'submit',context:{name:{'@path':'/name'}}}}}]}};
const session={engine:'a2a',a2aBinding:binding,a2uiJournal:{version:1,binding,seq:1,entries:[{seq:1,message}]}};
const context={crypto,structuredA2aReady:true,selectedFiles:new Set(),draftUuid:/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,normalizeA2uiDirty:x=>JSON.parse(JSON.stringify(x)),readDispatchSession:()=>session,a2aConfig:{resolve(){}},require:name=>{if(name==='./a2ui-main-bridge.cjs')return require('../src/a2ui-main-bridge.cjs');throw Error('unexpected dependency');}};
vm.runInNewContext(source.slice(start,end)+';globalThis.parse=draftRequest;',context);
const structured=()=>({seq:1,binding:{...binding},model:{version:'1.0',surfaces:{card:{name:'new'}}},drafts:[{surfaceId:'card',generation:1,entries:[['/name','new']]}]});
const payload=()=>({sessionId:'s',text:'hello',attachments:[],mode:'a2a',clientRunId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',clientRawText:'hello',clientA2uiDirty:[['card',[[1,[['/name','new']]]]],['local-only',[[1,[['/private','draft']]]]]],clientStructuredA2ui:structured()});
test('candidate text request validates the snapshot and fingerprints it',()=>{
 const p=payload(),result=context.parse(p);assert.equal(result.kind,'text');assert.equal(result.dirty[0][0],'card');assert.equal(result.dirty[1][0],'local-only');assert.equal(result.structured.drafts.length,1);assert.ok(result.structured);const changed=payload();changed.clientStructuredA2ui.model.surfaces.card.name='forged';assert.throws(()=>context.parse(changed),/数据模型已变化/);
 const without=payload();delete without.clientStructuredA2ui;assert.notEqual(result.fingerprint,context.parse(without).fingerprint);
});
test('candidate action accepts empty text only with validated action and matching recovery snapshot',()=>{
 const p=payload(),action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}},submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};p.text='';delete p.clientRawText;p.clientRecoveryKind='a2ui';p.clientA2uiDirty=[['card',[[1,[['/name','new']]]]]];p.clientA2uiSubmitted=submitted;p.clientStructuredA2ui.action=action;p.clientStructuredA2ui.submitted=submitted;
 assert.equal(context.parse(p).kind,'a2ui');const forged=structuredClone(p);forged.clientA2uiDirty[0][1][0][1][0][1]='changed';assert.throws(()=>context.parse(forged),/草稿已变化/);const missing=structuredClone(p);delete missing.clientStructuredA2ui;assert.throws(()=>context.parse(missing));
});
