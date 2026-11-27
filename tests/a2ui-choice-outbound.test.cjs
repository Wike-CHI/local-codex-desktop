'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID,getCatalog}=require('../src/a2ui-catalog.cjs');
const {validateComponent}=require('../src/a2ui-catalog-validate.cjs');
const {negotiate,EXTENSION}=require('../src/a2a-agent-card.cjs');
const {validateDrafts,validateRenderedSurfaces}=require('../src/a2ui-outbound-policy.cjs');
const {prepareA2uiOutbound}=require('../src/a2ui-outbound.cjs');
const picker={id:'pick',component:'ChoicePicker',value:{'@path':'/choice'},variant:'multipleSelection',options:[{label:'A',value:'a'},{label:{'@path':'/label'},value:'b'}]};
function surface(...items){return {data:{choice:[],label:'B'},components:new Map([['root',{id:'root',component:'Column',children:items.map(x=>x.id)}],...items.map(x=>[x.id,x])])};}
test('choice catalog preserves both prior schemas and negotiates best supported version',()=>{
 assert.ok(validateComponent(picker,CATALOG_ID));for(const id of [FORM_CATALOG_ID,LEGACY_CATALOG_ID])assert.equal(validateComponent(picker,id),false);
 assert.equal(Object.hasOwn(getCatalog(FORM_CATALOG_ID).components,'Slider'),true);assert.equal(Object.hasOwn(getCatalog(LEGACY_CATALOG_ID).components,'Slider'),false);
 const registered=ids=>({capabilities:{extensions:[{uri:EXTENSION,params:{supportedCatalogIds:ids}}]}});
 assert.equal(negotiate(registered([FORM_CATALOG_ID,LEGACY_CATALOG_ID])).catalogId,FORM_CATALOG_ID);assert.equal(negotiate(registered([CATALOG_ID,FORM_CATALOG_ID]),FORM_CATALOG_ID).catalogId,FORM_CATALOG_ID);
});
test('choice edits obey ordered unique options and all shared path controls',()=>{
 const s=surface(picker);for(const v of [[],['a'],['a','b']])assert.doesNotThrow(()=>validateDrafts(s,[['/choice',v]]));
 for(const v of [['b','a'],['a','a'],['c'],'a',[1]])assert.throws(()=>validateDrafts(s,[['/choice',v]]));
 const single={...picker,id:'single',variant:'singleSelection'};assert.throws(()=>validateDrafts(surface(picker,single),[['/choice',['a','b']]]));
 assert.throws(()=>validateDrafts(surface({...picker,options:[{value:'a'},{value:'a'}]}),[['/choice',['a']]]));
});
test('choice rendering budget includes all options and filtering controls',()=>{
 const many=Array.from({length:11},(_,i)=>({...picker,id:'p'+i,filterable:true,options:Array.from({length:100},(_,j)=>({value:String(j),label:String(j)}))}));
 assert.throws(()=>validateRenderedSurfaces(new Map([['s',surface(...many)]]),new Set(['s'])),/渲染数量/);
});
test('choice action is derived from journal and rejects invalid selection order',()=>{
 const binding={id:'agent',revision:'v1'},sessionId='session';
 const root={id:'root',component:'Column',children:['pick','go']},label={id:'label',component:'Text',text:'save'},go={id:'go',component:'Button',child:'label',action:{event:{name:'save',context:{selected:{'@path':'/choice'}}}}};
 const message={version:'1.0',createSurface:{surfaceId:'form',catalogId:CATALOG_ID,sendDataModel:true,dataModel:{choice:[],label:'B'},components:[root,picker,go,label]}};
 const journal={version:1,binding,catalogId:CATALOG_ID,seq:1,entries:[{seq:1,message}]};
 const payload={seq:1,binding,model:{version:'1.0',surfaces:{form:{choice:['a','b'],label:'B'}}},drafts:[{surfaceId:'form',generation:1,entries:[['/choice',['a','b']]]}],action:{surfaceId:'form',sourceComponentId:'go',name:'save',timestamp:'2026-11-26T00:00:00.000Z',context:{selected:['a','b']},userMessage:''},submitted:{surfaceId:'form',generation:1,entries:[['/choice',['a','b']]]}};
 const result=prepareA2uiOutbound({sessionId,binding,journal,payload});assert.deepEqual(result.action.action.context.selected,['a','b']);
 const bad=structuredClone(payload);bad.model.surfaces.form.choice=['b','a'];bad.drafts[0].entries[0][1]=['b','a'];bad.submitted.entries[0][1]=['b','a'];bad.action.context.selected=['b','a'];assert.throws(()=>prepareA2uiOutbound({sessionId,binding,journal,payload:bad}),/草稿值/);
});
