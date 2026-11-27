'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID,getCatalog}=require('../src/a2ui-catalog.cjs');
const {validateComponent}=require('../src/a2ui-catalog-validate.cjs');
const {negotiate,EXTENSION}=require('../src/a2a-agent-card.cjs');
const {reachable}=require('../src/a2ui-outbound-policy.cjs');
test('display catalog remains versioned and safely negotiates old sessions',()=>{
 const card=ids=>({capabilities:{extensions:[{uri:EXTENSION,params:{supportedCatalogIds:ids}}]}});
 assert.equal(negotiate(card([CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID])).catalogId,CHOICE_CATALOG_ID);
 assert.equal(negotiate(card([CATALOG_ID,CHOICE_CATALOG_ID]),CHOICE_CATALOG_ID).catalogId,CHOICE_CATALOG_ID);
 assert.equal(negotiate(card([CATALOG_ID]),CHOICE_CATALOG_ID).mode,'none');
 for(const name of ['List','Icon','Divider','Image']){assert.ok(getCatalog(CATALOG_ID).components[name]);for(const old of [CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID])assert.equal(Object.hasOwn(getCatalog(old).components,name),false);}
});
test('display components reject unsafe URLs and dynamic or oversized lists',()=>{
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP8zwAFTDAGAwATKQED8NgHhAAAAABJRU5ErkJggg==';
 for(const c of [{id:'root',component:'List',children:['img','icon','divider']},{id:'img',component:'Image',url:png,description:'image'},{id:'bound',component:'Image',url:{'@path':'/picture'}},{id:'icon',component:'Icon',name:{'@path':'/icon'}},{id:'divider',component:'Divider'}])assert.equal(validateComponent(c,CATALOG_ID),true);
 for(const url of ['https://example.test/image.png','data:image/svg+xml;base64,PHN2Zy8+','data:image/png;base64,@@@','data:image/png;base64,'+'A'.repeat(131072)])assert.equal(validateComponent({id:'x',component:'Image',url},CATALOG_ID),false);
 for(const children of [{path:'/items',componentId:'x'},Array(101).fill('x')])assert.equal(validateComponent({id:'root',component:'List',children},CATALOG_ID),false);
 assert.equal(validateComponent({id:'x',component:'Image',url:{'@path':'/constructor/x'}},CATALOG_ID),false);
 assert.equal(validateComponent({id:'x',component:'Image',url:png},CHOICE_CATALOG_ID),false);
 const nodes=new Map([['root',{id:'root',component:'List',children:['a','b']}],['a',{id:'a',component:'Divider'}],['b',{id:'b',component:'Icon',name:'search'}]]);assert.deepEqual([...reachable(nodes)].sort(),['a','b','root']);
});
