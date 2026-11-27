'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolvePath, collectInstances, assertStableDraftPaths, validateInstanceAction, validateDynamicCandidate } = require('../src/a2ui-instance-tree.cjs');
const {CATALOG_ID,DYNAMIC_CATALOG_ID,getCatalog,isCatalog}=require('../src/a2ui-catalog.cjs');
const {validateComponent}=require('../src/a2ui-catalog-validate.cjs');
const {negotiate,EXTENSION}=require('../src/a2a-agent-card.cjs');

test('dynamic catalog and negotiation remain behind the explicit candidate gate',()=>{
 const card={capabilities:{extensions:[{uri:EXTENSION,params:{acceptsInlineCatalogs:true}}]}};
 assert.equal(isCatalog(DYNAMIC_CATALOG_ID),false);
 assert.throws(()=>getCatalog(DYNAMIC_CATALOG_ID));
 assert.equal(negotiate(card).catalogId,CATALOG_ID);
 assert.equal(negotiate(card,undefined,{allowDynamic:true}).catalogId,DYNAMIC_CATALOG_ID);
 assert.equal(negotiate(card,CATALOG_ID,{allowDynamic:true}).catalogId,CATALOG_ID);
 const list={id:'root',component:'List',children:{path:'/rows',componentId:'row'}};
 assert.equal(validateComponent(list,DYNAMIC_CATALOG_ID),false);
 assert.equal(validateComponent(list,DYNAMIC_CATALOG_ID,{allowDynamic:true}),true);
 assert.equal(validateComponent({...list,children:{path:'/rows/~2',componentId:'row'}},DYNAMIC_CATALOG_ID,{allowDynamic:true}),false);
 assert.equal(validateComponent({id:'x',component:'TextField',value:{'@path':'name'}},DYNAMIC_CATALOG_ID,{allowDynamic:true}),true);
 assert.equal(validateComponent({id:'x',component:'TextField',value:{'@path':'name'}},CATALOG_ID),false);
});

test('dynamic instances are rebuilt from committed nested arrays and retain their scope', () => {
  const components = new Map([
    ['root', { component: 'List', children: { path: '/rows', componentId: 'row' } }],
    ['row', { component: 'Column', children: ['button', 'nested'] }],
    ['button', { component: 'Button', child: 'text' }],
    ['text', { component: 'Text' }],
    ['nested', { component: 'List', children: { path: 'children', componentId: 'text' } }],
  ]);
  const result = collectInstances({ components, data: { rows: [{ children: [1, 2] }, { children: [3] }] } });
  assert.deepEqual(result.instances.filter(item => item.id === 'button').map(item => item.scope).sort(), ['/rows/0', '/rows/1']);
  assert.deepEqual(result.instances.filter(item => item.id === 'text' && item.scope.includes('children')).map(item => item.scope).sort(), ['/rows/0/children/0', '/rows/0/children/1', '/rows/1/children/0']);
  assert.deepEqual([...result.listPaths].sort(), ['/rows', '/rows/0/children', '/rows/1/children']);
});

test('drafts cannot replace the list or its ancestors used to verify instance scope', () => {
  const lists = new Set(['/form/rows', '/form/rows/0/children']);
  assert.throws(() => assertStableDraftPaths(['/form'], lists), /列表结构/);
  assert.throws(() => assertStableDraftPaths(['/form/rows'], lists), /列表结构/);
  assert.throws(() => assertStableDraftPaths(['/form/rows/1'], lists), /列表结构/);
  assert.throws(() => assertStableDraftPaths(['/form/rows/0'], lists), /列表结构/);
  assert.throws(() => assertStableDraftPaths(['/form/rows/length'], lists), /列表结构/);
  assert.doesNotThrow(() => assertStableDraftPaths(['/form/rows/0/name'], lists));
  assert.doesNotThrow(() => assertStableDraftPaths(['/other'], lists));
});

test('candidate validates editable instances, reconstructed model and exact submission', () => {
  const components = new Map([
    ['root',{component:'List',children:{path:'/rows',componentId:'row'}}],
    ['row',{component:'Column',children:['field','button']}],
    ['field',{component:'TextField',value:{'@path':'name'}}],
    ['button',{component:'Button',child:'label',action:{event:{name:'save',context:{value:{'@path':'name'}}}}}],
    ['label',{component:'Text'}],
  ]);
  const surface={components,data:{rows:[{name:'a'},{name:'b'}]}};
  const model={rows:[{name:'edited'},{name:'b'}]}, entries=[['/rows/0/name','edited']];
  const action={sourceComponentId:'button',instanceScope:'/rows/0',name:'save',context:{value:'edited'}};
  assert.doesNotThrow(()=>validateDynamicCandidate(surface,model,action,{entries},entries));
  assert.throws(()=>validateDynamicCandidate(surface,{rows:[{name:'edited'},{name:'forged'}]},action,{entries},entries),/数据模型/);
  assert.throws(()=>validateDynamicCandidate(surface,model,action,{entries:[['/rows/0/name','forged']]},entries),/提交快照/);
  assert.throws(()=>validateDynamicCandidate(surface,model,action,{entries:[]},entries),/提交快照/);
  assert.throws(()=>validateDynamicCandidate(surface,model,action,{entries:[...entries,...entries]},entries),/提交快照/);
  assert.throws(()=>validateDynamicCandidate(surface,model,{...action,instanceScope:'/rows/1'},{entries},entries),/内容|路径/);
  assert.throws(()=>validateDynamicCandidate(surface,model,action,{entries},[['/rows/0/name',true]]),/控件/);
  components.get('button')['@checks']=[{condition:true}];
  assert.throws(()=>validateDynamicCandidate(surface,model,action,{entries},entries),/校验规则/);
});

test('only actually serialized message bindings participate in promotion', () => {
 const components=new Map([
  ['root',{component:'List',children:{path:'/rows',componentId:'row'}}],
  ['row',{component:'Column',children:['number','button']}],
  ['number',{component:'Slider',value:{'@path':'n'},min:0,max:10}],
  ['button',{component:'Button',child:'label',action:{event:{name:'save',context:{},userMessage:{'@path':'n'}}}}],
  ['label',{component:'Text'}],
 ]);
 const surface={components,data:{rows:[{n:1}]}}, model={rows:[{n:2}]}, entries=[['/rows/0/n',2]];
 const action={sourceComponentId:'button',instanceScope:'/rows/0',name:'save',context:{}};
 assert.doesNotThrow(()=>validateDynamicCandidate(surface,model,action,{entries:[]},entries));
 assert.throws(()=>validateDynamicCandidate(surface,model,action,{entries},entries),/提交路径/);
});

test('row action is authenticated against a real instance and its own bound values', () => {
  const components = new Map([
    ['root', { component: 'List', children: { path: '/rows', componentId: 'button' } }],
    ['button', { component: 'Button', child: 'label', action: { event: { name: 'save', context: { value: { '@path': 'name' } } } } }],
    ['label', { component: 'Text' }],
  ]);
  const data = { rows: [{ name: 'alpha' }, { name: 'beta' }] }, surface = { components, data };
  const action = { sourceComponentId: 'button', instanceScope: '/rows/0', name: 'save', context: { value: 'alpha' } };
  const submitted = { entries: [['/rows/0/name', 'alpha']] };
  assert.doesNotThrow(() => validateInstanceAction(surface, data, action, submitted));
  assert.throws(() => validateInstanceAction(surface, data, { ...action, instanceScope: '/rows/1' }, submitted), /内容/);
  assert.throws(() => validateInstanceAction(surface, data, { ...action, instanceScope: '/rows/2' }, submitted), /来源/);
  assert.throws(() => validateInstanceAction(surface, data, action, { entries: [['/rows/1/name', 'beta']] }), /路径/);
});

test('invalid pointers, non-arrays, cycles and exhausted node budgets fail closed', () => {
  for (const path of ['/bad~2escape', '/rows//x', '/__proto__/x', '/constructor']) assert.throws(() => resolvePath(path));
  assert.equal(resolvePath('a~1b', '/rows/0'), '/rows/0/a~1b');
  const make = (spec, data) => ({ components: new Map([['root', { component: 'List', children: spec }], ['child', { component: 'Text' }]]), data });
  assert.throws(() => collectInstances(make({ path: '/rows', componentId: 'child' }, { rows: {} })), /列表数据/);
  assert.throws(() => collectInstances(make({ path: '/rows', componentId: 'root' }, { rows: [1] })), /循环/);
  assert.throws(() => collectInstances(make({ path: '/rows', componentId: 'child' }, { rows: Array(1001) })), /数量/);
  assert.equal(collectInstances(make({ path: '', componentId: 'child' }, [1])).instances.find(x => x.id === 'child').scope, '/0');
});
