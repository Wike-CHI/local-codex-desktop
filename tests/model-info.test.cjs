'use strict'; const test=require('node:test');const assert=require('node:assert/strict');const {loadedContext}=require('../src/model-info.cjs');
test('只读取实际加载实例的上下文，不使用模型标称上限',async()=>{const mock=async(url,options)=>{assert.equal(options.redirect,'error');return {ok:true,json:async()=>({models:[{key:'model',max_context_length:262144,loaded_instances:[{id:'model',config:{context_length:98304}}]}]})};};assert.equal(await loadedContext('http://127.0.0.1:1235/v1','model',mock),98304);assert.equal(await loadedContext('http://127.0.0.1:1235/v1','other',mock),null);assert.equal(await loadedContext('https://example.com/v1','model',mock),null);});

const {resolveContext}=require('../src/model-info.cjs');
test('llama.cpp returns loaded per-slot context for the matching model only',async()=>{
 const paths=[];
 const fetcher=async(url,options)=>{paths.push(url.pathname);assert.equal(options.redirect,'error');assert.equal(url.search,'');return {ok:true,json:async()=>url.pathname==='/props'?{model_alias:'active',default_generation_settings:{n_ctx:262144}}:{models:[]}};};
 assert.deepEqual(await resolveContext({baseUrl:'http://127.0.0.1:19483/v1?token=secret',model:'active'},fetcher),{tokens:262144,source:'llama.cpp'});
 assert.deepEqual(paths,['/api/v1/models','/props']);
 assert.deepEqual(await resolveContext({baseUrl:'http://127.0.0.1:19483/v1',model:'other'},fetcher),{tokens:null,source:'unknown'});
});
test('configured context has precedence and unknown cloud endpoints are never probed',async()=>{
 const never=async()=>{throw new Error('unexpected probe');};
 assert.deepEqual(await resolveContext({baseUrl:'https://example.com/v1',model:'m',contextWindow:131072},never),{tokens:131072,source:'configured'});
 assert.deepEqual(await resolveContext({baseUrl:'https://example.com/v1',model:'m'},never),{tokens:null,source:'unknown'});
 assert.deepEqual(await resolveContext({baseUrl:'http://u:p@127.0.0.1/v1',model:'m'},never),{tokens:null,source:'unknown'});
 assert.deepEqual(await resolveContext({baseUrl:'http://127.0.0.1:1234/providerA/v1',model:'m'},never),{tokens:null,source:'unknown'});
});
test('missing, malformed, mismatched and unavailable context never use advertised maximum',async()=>{
 for(const result of [null,{}, {model_alias:'m',default_generation_settings:{n_ctx:0}}, {model_alias:'m',default_generation_settings:{n_ctx:'131072'}}, {model_alias:'other',default_generation_settings:{n_ctx:131072}}, {model_alias:'m',n_ctx_train:262144}]){
  const fetcher=async(url)=>({ok:true,json:async()=>url.pathname==='/props'?result:{models:[{id:'m',max_context_length:262144}]}});
  assert.deepEqual(await resolveContext({baseUrl:'http://localhost:1234/v1',model:'m'},fetcher),{tokens:null,source:'unknown'});
 }
 assert.deepEqual(await resolveContext({baseUrl:'http://localhost:1234/v1',model:'m'},async()=>{throw Error('offline');}),{tokens:null,source:'unknown'});
});
