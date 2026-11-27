'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');const {threadOptions}=require('../src/thread-options.cjs');
test('SDK thread options default to existing behavior and persist selected directories',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-thread-')),workspace=path.join(root,'workspace'),extra=path.join(root,'extra');fs.mkdirSync(workspace);fs.mkdirSync(extra);let store;
 try {store=new Store(path.join(root,'data'));let defaults=threadOptions({...store.settings(),workspace});assert.equal(defaults.skipGitRepoCheck,true);assert.equal(defaults.threadSource,undefined);assert.deepEqual(defaults.additionalDirectories,[]);
  assert.throws(()=>store.saveSettings({workspace,additionalDirectories:[extra]}),/选择/);
  store.saveSettings({workspace,additionalDirectories:[extra],threadSource:'desktop',skipGitRepoCheck:false},{selectedAdditionalDirectories:[extra]});store.close();store=new Store(path.join(root,'data'));
  const saved=store.settings(),opts=threadOptions(saved);assert.deepEqual(saved.additionalDirectories,[fs.realpathSync(extra)]);assert.deepEqual(opts.additionalDirectories,saved.additionalDirectories);assert.equal(opts.threadSource,'desktop');assert.equal(opts.skipGitRepoCheck,false);
  store.saveSettings({additionalDirectories:[extra]});assert.throws(()=>store.saveSettings({threadSource:'a\nb'}),/来源/);assert.throws(()=>store.saveSettings({skipGitRepoCheck:'true'}),/Git/);assert.throws(()=>store.saveSettings({additionalDirectories:[path.join(root,'absent')]}),/目录/);
  store.saveSettings({additionalDirectories:[]});assert.deepEqual(store.settings().additionalDirectories,[]);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('a granted canonical path does not grant a changed symlink target',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-thread-link-')),one=path.join(root,'one'),two=path.join(root,'two'),link=path.join(root,'link');fs.mkdirSync(one);fs.mkdirSync(two);let store;
 try{
  try{fs.symlinkSync(one,link,'junction');}catch{t.skip('directory links unavailable');return;}
  const grant=fs.realpathSync(link);fs.unlinkSync(link);fs.symlinkSync(two,link,'junction');store=new Store(path.join(root,'data'));
  assert.throws(()=>store.saveSettings({additionalDirectories:[link]},{selectedAdditionalDirectories:[grant]}),/选择/);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('saved directory changed to a junction is rejected before thread startup or resume',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-thread-swap-')),chosen=path.join(root,'chosen'),other=path.join(root,'other'),probe=path.join(root,'probe');fs.mkdirSync(chosen);fs.mkdirSync(other);let store;
 try{
  try{fs.symlinkSync(other,probe,'junction');fs.unlinkSync(probe);}catch{t.skip('directory links unavailable');return;}
  store=new Store(path.join(root,'data'));store.saveSettings({additionalDirectories:[chosen]},{selectedAdditionalDirectories:[fs.realpathSync(chosen)]});
  assert.deepEqual(threadOptions(store.settings()).additionalDirectories,[fs.realpathSync(chosen)]);
  fs.rmdirSync(chosen);fs.symlinkSync(other,chosen,'junction');
  assert.throws(()=>threadOptions(store.settings()),/附加目录.*重新选择/);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
