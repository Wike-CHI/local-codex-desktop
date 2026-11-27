'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {prepareA2uiOutbound}=require('../src/a2ui-outbound.cjs');
const binding={id:'agent-a',revision:'rev-1'};
const message={version:'1.0',createSurface:{surfaceId:'card',sendDataModel:true,dataModel:{name:'old'},components:[{id:'root',component:'Column',children:['input','go']},{id:'input',component:'TextField',value:{'@path':'/name'}},{id:'go',component:'Button',action:{event:{name:'submit',context:{name:{'@path':'/name'}}}}}]}};
const journal={version:1,binding,seq:1,entries:[{seq:1,message}]};
const payload=()=>({seq:1,binding,model:{version:'1.0',surfaces:{card:{name:'new'}}},drafts:[{surfaceId:'card',generation:1,entries:[['/name','new']]}]});
test('experimental dynamic dispatch verifies row scope and is disabled by default',async()=>{
 const {DYNAMIC_CATALOG_ID}=require('../src/a2ui-catalog.cjs');
 const dynamic={version:'1.0',createSurface:{surfaceId:'card',catalogId:DYNAMIC_CATALOG_ID,sendDataModel:true,dataModel:{rows:[{name:'a'},{name:'b'}]},components:[{id:'root',component:'List',children:{path:'/rows',componentId:'row'}},{id:'row',component:'Column',children:['input','go']},{id:'input',component:'TextField',value:{'@path':'name'}},{id:'go',component:'Button',child:'label',action:{event:{name:'submit',context:{name:{'@path':'name'}}}}},{id:'label',component:'Text',text:'Save'}]}};
 const record={version:1,binding,catalogId:DYNAMIC_CATALOG_ID,seq:1,entries:[{seq:1,message:dynamic}]};
 const {prepareA2uiBatch}=require('../src/a2ui-journal.cjs');
 const session={engine:'a2a',a2aBinding:binding},checkpoint={kind:'a2a-turn',phase:'running',binding};
 await assert.rejects(prepareA2uiBatch({session,checkpoint,sessionId:'s',binding,catalogId:DYNAMIC_CATALOG_ID,messages:[dynamic]}),/目录/);
 const batch=await prepareA2uiBatch({session,checkpoint,sessionId:'s',binding,catalogId:DYNAMIC_CATALOG_ID,messages:[dynamic],allowDynamic:true});
 assert.deepEqual(JSON.parse(batch.journalJson),record);
 const p={seq:1,binding,model:{version:'1.0',surfaces:{card:{rows:[{name:'new'},{name:'b'}]}}},drafts:[{surfaceId:'card',generation:1,entries:[['/rows/0/name','new']]}],action:{surfaceId:'card',sourceComponentId:'go',instanceScope:'/rows/0',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}},submitted:{surfaceId:'card',generation:1,entries:[['/rows/0/name','new']]}};
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/目录/);
 const result=prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p,allowDynamic:true});
 assert.equal(result.action.action.context.name,'new');assert.equal('instanceScope' in result.action.action,false);
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:{...p,action:{...p.action,instanceScope:'/rows/1'}},allowDynamic:true}),/内容|路径/);
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:{...p,submitted:{...p.submitted,entries:[]}},allowDynamic:true}),/提交快照/);
});
test('outbound model is rebuilt from bound journal and current drafts',()=>{
 const x=prepareA2uiOutbound({sessionId:'s',binding,journal,payload:payload()});
 assert.deepEqual(JSON.parse(JSON.stringify(x.snapshot)),payload().model);
 const forged=payload();forged.model.surfaces.other={secret:'other agent'};
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal,payload:forged}),/数据模型已变化/);
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal,payload:{...payload(),seq:0}}),/记录已变化/);
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding:{id:'agent-b',revision:'rev-2'},journal,payload:payload()}),/绑定已变化/);
});
test('action must be sourced by a known button and submit matching draft values',()=>{
 const p=payload();p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 const result=prepareA2uiOutbound({sessionId:'s',binding,journal,payload:p});assert.equal(result.action.action.sourceComponentId,'go');
 const experimental=prepareA2uiOutbound({sessionId:'s',binding,journal,payload:p,allowDynamic:true});assert.equal(experimental.action.action.sourceComponentId,'go');
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal,payload:{...p,action:{...p.action,name:'other'}}}),/来源无效/);
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal,payload:{...p,action:{...p.action,context:{name:'tampered'}}}}),/动作内容已变化/);
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal,payload:{...p,submitted:{...p.submitted,entries:[['/name','bad']]}}}),/草稿已更改/);
});
test('cannot edit display-only data or bypass button and input checks',()=>{
 const p=payload();p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 const item=structuredClone(message);item.createSurface.dataModel.role='viewer';item.createSurface.components[0].children.push('role');item.createSurface.components.push({id:'role',component:'Text',text:{'@path':'/role'}});
 const record={...journal,entries:[{seq:1,message:item}]};const forged=structuredClone(p);forged.drafts[0].entries.push(['/role','admin']);forged.model.surfaces.card.role='admin';
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:forged}),/可编辑字段/);
 item.createSurface.components.find(c=>c.id==='go')['@checks']=[{condition:{'@path':'/allow'}}];item.createSurface.dataModel.allow=false;
 const blocked=structuredClone(p);blocked.model.surfaces.card.role='viewer';blocked.model.surfaces.card.allow=false;
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:blocked}),/校验未通过/);
 item.createSurface.components.find(c=>c.id==='go')['@checks']=[];item.createSurface.components.find(c=>c.id==='input')['@checks']=[{condition:{'@call':'required',args:{value:{'@path':'/name'}}}}];item.createSurface.dataModel.name='';
 assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:blocked}));
 const empty=structuredClone(blocked);empty.drafts[0].entries[0][1]='';empty.model.surfaces.card.name='';empty.action.context.name='';empty.submitted.entries[0][1]='';
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:empty}),/校验未通过/);
 item.createSurface.components.find(c=>c.id==='input')['@checks']=[{condition:{'@call':'required',args:{value:{'@call':'unknown',args:{}}}}}];
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:blocked}),/不支持此 A2UI 校验/);
});
test('render limits prevent invoking hidden 101st child and exhausted total budget',()=>{
 const p=payload();p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 const item=structuredClone(message),root=item.createSurface.components[0];item.createSurface.components.push({id:'dummy',component:'Text',text:'x'});
 root.children=Array(98).fill('dummy').concat(['input','go']);const record={...journal,entries:[{seq:1,message:item}]};assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 root.children.splice(99,0,'dummy');assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/子组件数量超过限制/);
 root.children=Array.from({length:11},(_,i)=>'row'+i).concat(['input','go']);for(let i=0;i<11;i++)item.createSurface.components.push({id:'row'+i,component:'Row',children:Array(99).fill('dummy')});assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/渲染数量超过限制/);
});
test('malformed warning validation result fails closed',()=>{
 const p=payload();p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 const item=structuredClone(message);item.createSurface.dataModel.warning={valid:false,severity:'warning',message:123};item.createSurface.components.find(c=>c.id==='go')['@checks']=[{condition:{'@path':'/warning'}}];p.model.surfaces.card.warning={valid:false,severity:'warning',message:123};const record={...journal,entries:[{seq:1,message:item}]};
 assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/校验结果无效/);
 item.createSurface.dataModel.warning.message='warning';p.model.surfaces.card.warning.message='warning';assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
});
test('native date and time fields reject impossible values while accepting valid edits',()=>{
 const p=payload(),item=structuredClone(message),record={...journal,entries:[{seq:1,message:item}]};const field=item.createSurface.components.find(c=>c.id==='input');field.component='DateTimeInput';field.enableDate=true;item.createSurface.dataModel.name='';
 const check=value=>{const x=structuredClone(p);x.drafts[0].entries[0][1]=value;x.model.surfaces.card.name=value;return ()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:x});};
 for(const value of ['2024-02-29','2000-02-29','2026-12-31','10000-01-01','10000-02-29',''])assert.doesNotThrow(check(value));
 assert.throws(check('10001-02-29'),/草稿值不符合/);
 for(const value of ['2023-02-29','1900-02-29','2024-04-31','2024-13-01','0000-01-01','2024-2-01'])assert.throws(check(value),/草稿值不符合/);
 delete field.enableDate;field.enableTime=true;for(const value of ['00:00','23:59','12:34:56.789',''])assert.doesNotThrow(check(value));
 for(const value of ['24:00','12:60','-1:00','11:22:60','12:34:56.1234'])assert.throws(check(value),/草稿值不符合/);
 field.enableDate=true;assert.doesNotThrow(check('renderer uses text for both'));
});
test('ambiguous date/time text fallback is explicitly blocked without modifying drafts',()=>{
 const p=payload(),item=structuredClone(message),record={...journal,entries:[{seq:1,message:item}]};const field=item.createSurface.components.find(c=>c.id==='input');field.component='DateTimeInput';item.createSurface.dataModel.name='legacy text';
 const original=structuredClone(p);field.enableTime=true;assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/文本回退.*草稿会保留/);assert.deepEqual(p,original);
 delete field.enableTime;field.enableDate=true;assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/文本回退.*草稿会保留/);
 field.enableTime=true;assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 delete field.enableTime;item.createSurface.dataModel.name='2024-01-01';assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/草稿值不符合/);
});
test('slider values obey range steps and tolerate decimal floating error',()=>{
 const p=payload(),item=structuredClone(message),record={...journal,entries:[{seq:1,message:item}]};const field=item.createSurface.components.find(c=>c.id==='input');Object.assign(field,{component:'Slider',min:0,max:10,steps:2});
 const check=value=>{const x=structuredClone(p);x.drafts[0].entries[0][1]=value;x.model.surfaces.card.name=value;return ()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:x});};
 for(const value of [0,5,10])assert.doesNotThrow(check(value));for(const value of [3,-1,11])assert.throws(check(value),/草稿值不符合/);
 Object.assign(field,{min:0,max:1,steps:10});assert.doesNotThrow(check(0.30000000000000004));assert.throws(check(0.35),/草稿值不符合/);
 delete field.steps;assert.throws(check(0.5),/草稿值不符合/);assert.doesNotThrow(check(1));
});
test('ordinary chat is not blocked by an unrelated nonsync complex surface',()=>{
 const extra={version:'1.0',createSurface:{surfaceId:'other',sendDataModel:false,dataModel:{},components:[{id:'root',component:'ChoicePicker',options:[]}]}};
 const record={...journal,seq:2,entries:[...journal.entries,{seq:2,message:extra}]};const p={seq:2,binding,model:{version:'1.0',surfaces:{card:{name:'old'}}},drafts:[]};
 assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 const edited=payload();edited.seq=2;edited.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};edited.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:edited}));
});
test('unrelated dynamic list is budgeted from its model without granting access to hidden targets',()=>{
 const extra={version:'1.0',createSurface:{surfaceId:'other',sendDataModel:false,dataModel:{items:['one','two']},components:[{id:'root',component:'List',children:{path:'/items',componentId:'row'}},{id:'row',component:'Text',text:{'@path':''}}]}};
 const record={...journal,seq:2,entries:[{seq:1,message:extra},{seq:2,message}]};const p=payload();p.seq=2;p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 extra.createSurface.dataModel.items=Array(996).fill('x');assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 extra.createSurface.dataModel.items=Array(997).fill('x');assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/渲染数量超过限制/);
 extra.createSurface.dataModel.items=['one'];extra.createSurface.components.push({id:'expand',component:'TextField',value:{'@path':'/items/9999'}});assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/渲染数量超过限制/);
 extra.createSurface.components.at(-1).value={'@path':'/items/length'};assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/渲染数量超过限制/);
});
test('nested dynamic lists and locally editable list sources use safe budget bounds',()=>{
 const extra={version:'1.0',createSurface:{surfaceId:'other',sendDataModel:false,dataModel:{groups:[{members:['a','b']},{members:['c']}]},components:[{id:'root',component:'List',children:{path:'/groups',componentId:'nested'}},{id:'nested',component:'List',children:{path:'members',componentId:'row'}},{id:'row',component:'Text',text:{'@path':''}}]}};
 const record={...journal,seq:2,entries:[{seq:1,message:extra},{seq:2,message}]};const p=payload();p.seq=2;p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 // Relative ChoicePicker bindings may alter a nonsync list without appearing
 // in outbound metadata. Reserve 100 entries for each affected list.
 extra.createSurface.components.push({id:'choice',component:'ChoicePicker',value:{'@path':'members'},options:[]});
 extra.createSurface.dataModel.groups=Array.from({length:11},()=>({members:[]}));assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/渲染数量超过限制/);
});
test('unrelated dynamic Column and Row are counted and filterable choice consumes extra budget',()=>{
 const extra={version:'1.0',createSurface:{surfaceId:'other',sendDataModel:false,dataModel:{items:['a','b']},components:[{id:'root',component:'Column',children:{path:'/items',componentId:'row'}},{id:'row',component:'Text',text:{'@path':''}}]}};
 const record={...journal,seq:2,entries:[{seq:1,message:extra},{seq:2,message}]};const p=payload();p.seq=2;p.action={surfaceId:'card',sourceComponentId:'go',name:'submit',timestamp:'2026-11-26T00:00:00.000Z',context:{name:'new'}};p.submitted={surfaceId:'card',generation:1,entries:[['/name','new']]};
 assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));extra.createSurface.components[0].component='Row';assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));
 extra.createSurface.components[0]={id:'root',component:'Column',children:['list','pick']};extra.createSurface.components.push({id:'list',component:'List',children:{path:'/items',componentId:'row'}},{id:'pick',component:'ChoicePicker',filterable:true,options:[]});extra.createSurface.dataModel.items=Array(992).fill('x');assert.doesNotThrow(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}));extra.createSurface.dataModel.items=Array(993).fill('x');assert.throws(()=>prepareA2uiOutbound({sessionId:'s',binding,journal:record,payload:p}),/渲染数量超过限制/);
});
