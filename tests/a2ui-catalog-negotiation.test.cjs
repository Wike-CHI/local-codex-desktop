'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID,getCatalog}=require('../src/a2ui-catalog.cjs');
const {EXTENSION,negotiate,readAgentCard}=require('../src/a2a-agent-card.cjs');
const {validateDrafts}=require('../src/a2ui-outbound-policy.cjs');
const {createRegistry}=require('../renderer/a2ui-state.js');
test('offers the fixed narrow catalog only when agent accepts inline or pre-registers it',()=>{
 const card=params=>({capabilities:{extensions:[{uri:EXTENSION,params}]}});
 const inline=negotiate(card({acceptsInlineCatalogs:true}));assert.equal(inline.mode,'inline');assert.deepEqual(inline.capabilities['1.0'].supportedCatalogIds,[CATALOG_ID]);assert.equal(inline.capabilities['1.0'].inlineCatalogs[0].catalogId,CATALOG_ID);
 inline.capabilities['1.0'].inlineCatalogs[0].components.Text={};assert.ok(getCatalog().components.Text.properties);
 const known=negotiate(card({supportedCatalogIds:[CATALOG_ID]}));assert.equal(known.mode,'registered');assert.equal(known.capabilities['1.0'].inlineCatalogs,undefined);
 for(const value of [{},card({acceptsInlineCatalogs:'true'}),card({supportedCatalogIds:['other']}),{capabilities:{extensions:[{uri:EXTENSION,params:{}},{uri:EXTENSION,params:{acceptsInlineCatalogs:true}}]}}])assert.equal(negotiate(value).mode,'none');
 assert.deepEqual(Object.keys(getCatalog().components).sort(),['Button','Card','CheckBox','ChoicePicker','Column','DateTimeInput','Divider','Icon','Image','List','Row','Slider','Text','TextField'].sort());
 assert.deepEqual(Object.keys(getCatalog(CHOICE_CATALOG_ID).components).sort(),['Button','Card','CheckBox','ChoicePicker','Column','DateTimeInput','Row','Slider','Text','TextField'].sort());
 assert.deepEqual(Object.keys(getCatalog(FORM_CATALOG_ID).components).sort(),['Button','Card','CheckBox','Column','DateTimeInput','Row','Slider','Text','TextField'].sort());
 assert.deepEqual(Object.keys(getCatalog(LEGACY_CATALOG_ID).components).sort(),['Button','Card','CheckBox','Column','Row','Text','TextField'].sort());assert.deepEqual(getCatalog().functions,{});
});
test('advertised bindings exclude invalid or unusable JSON Pointer paths',()=>{
 const schema=getCatalog().components.TextField.properties.value.properties['@path'];
 const valid=path=>path.length<=schema.maxLength&&new RegExp(schema.pattern).test(path);
 const allowed=['/name','/nested/name','/a~1b','/a~0b','/nested/~1value'];
 const denied=['','/','/bad~2','/bad~','/a//b','//a','/a/','/__proto__/x','/nested/prototype/x','/nested/constructor','/'+ 'a'.repeat(1024)];
 const state=createRegistry(),lease=state.openOwner('path-test');
 for(const path of allowed){
  assert.equal(valid(path),true,path);
  const field={id:'field',component:'TextField',value:{'@path':path}};
  const surface={components:new Map([['root',{id:'root',component:'Column',children:['field']}],['field',field]]),data:{}};
  assert.doesNotThrow(()=>validateDrafts(surface,[[path,'x']]),path);
  const id='s'+allowed.indexOf(path);const generation=state.apply(lease,{version:'1.0',createSurface:{surfaceId:id,sendDataModel:true,dataModel:{},components:[]}});
  assert.doesNotThrow(()=>state.draft(lease,id,generation,path,'x'),path);
 }
 for(const path of denied)assert.equal(valid(path),false,path);
});
test('card request sends no credentials and bounds response, redirects and timeout',async()=>{
 let options;const fetchImpl=async(_url,opts)=>{options=opts;return new Response(JSON.stringify({capabilities:{extensions:[]}}),{headers:{'content-type':'application/json'}});};
 assert.ok(await readAgentCard('https://agent.example/card',{fetchImpl}));assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,undefined);assert.equal(options.headers.Authorization,undefined);
 for(const url of ['http://example.test/card','https://name:secret@example.test/card','https://example.test/card?token=x'])await assert.rejects(readAgentCard(url,{fetchImpl}));
 await assert.rejects(readAgentCard('http://127.0.0.1/card',{fetchImpl:async()=>new Response('x'.repeat(256*1024+1))}),/过大/);
 await assert.rejects(readAgentCard('https://agent.example/card',{timeoutMs:5,fetchImpl:(_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))}),/超时/);
});
