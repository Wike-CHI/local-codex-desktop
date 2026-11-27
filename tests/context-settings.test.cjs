'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const {Store}=require('../src/store.cjs');
test('context window persists, validates and can return to automatic',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'context-setting-'));let store;
 try {store=new Store(root);assert.equal(store.settings().contextWindow,0);store.saveSettings({contextWindow:'131072'});assert.equal(store.settings().contextWindow,131072);assert.throws(()=>store.saveSettings({contextWindow:'4095'}),/上下文窗口/);assert.throws(()=>store.saveSettings({contextWindow:'1.5'}),/上下文窗口/);assert.throws(()=>store.saveSettings({contextWindow:'1e5'}),/上下文窗口/);store.saveSettings({contextWindow:''});assert.equal(store.settings().contextWindow,0);store.close();store=null;store=new Store(root);assert.equal(store.settings().contextWindow,0);}finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('changing model or service resets old window unless explicitly changed',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'context-target-'));let store;
 try {store=new Store(root);store.saveSettings({contextWindow:'131072'});store.saveSettings({model:'other',contextWindow:'131072'});assert.equal(store.settings().contextWindow,0);store.saveSettings({contextWindow:131072});store.saveSettings({baseUrl:'http://127.0.0.1:19483/v1',contextWindow:'262144',contextWindowExplicit:true});assert.equal(store.settings().contextWindow,262144);store.saveSettings({providerMode:'cloud',baseUrl:'https://example.test/v1',contextWindow:262144});assert.equal(store.settings().contextWindow,0);}finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
