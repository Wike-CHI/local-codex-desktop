'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {listDirectory}=require('../src/workspace-list.cjs');
test('directory pagination returns all sorted entries, detects changes and rejects bad cursors',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-pages-'));
 try{
  for(let i=1099;i>=0;i--)fs.writeFileSync(path.join(root,'file-'+String(i).padStart(4,'0')),'');
  fs.mkdirSync(path.join(root,'folder'));
  try{fs.symlinkSync(path.join(root,'folder'),path.join(root,'link'),'junction');}catch(error){if(!['EPERM','EACCES'].includes(error.code))throw error;}
  const a=listDirectory(root),b=listDirectory(root,{offset:a.nextOffset,snapshot:a.snapshot});
  assert.equal(a.items.length,1000);assert.equal(b.items.length,101);assert.equal(b.nextOffset,null);assert.equal(a.total,1101);
  assert.equal(a.items[0].name,'folder');assert.deepEqual([...a.items,...b.items].slice(1).map(x=>x.name),Array.from({length:1100},(_,i)=>'file-'+String(i).padStart(4,'0')));
  fs.writeFileSync(path.join(root,'another'),'');assert.throws(()=>listDirectory(root,{offset:a.nextOffset,snapshot:a.snapshot}),/已变化/);
  assert.throws(()=>listDirectory(root,{offset:1,snapshot:'bad'}),/分页状态/);assert.throws(()=>listDirectory(root,{offset:-1}),/分页位置/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('late page result is discarded after directory changes',async()=>{
 const elems=new Map();class Element{constructor(){this.children=[];this.handlers={};this.classList={add(){},remove(){},contains(){return false}};}addEventListener(k,f){this.handlers[k]=f}append(...x){this.children.push(...x)}replaceChildren(){this.children=[]}}
 const get=id=>{if(!elems.has(id))elems.set(id,new Element());return elems.get(id)};
 const state={current:{id:'s',workspace:'root'},settings:{}},requests=[];
 const api={listWorkspacePage:(p,s,o)=>new Promise(resolve=>requests.push({p,s,o,resolve}))};
 const source=fs.readFileSync('renderer/app.js','utf8'),body=source.slice(source.indexOf('let fileLocation=null'),source.indexOf('const cloudDialog='));
 const context={state,api,$:get,node:()=>new Element(),window:{workspaceEditor:{confirmDiscard:()=>true,close(){}}},document:{getElementById:get,createElement:()=>new Element(),body:new Element()},toast(){},errorText:String};
 vm.runInNewContext('let fileRequestSequence=0;'+body+';this.showFiles=showFiles;this.moreFiles=moreFiles',context);
 const first=context.showFiles('root');requests[0].resolve({items:[{name:'old',path:'old',isDirectory:false}],total:2,nextOffset:1,snapshot:'one'});await first;
 const more=context.moreFiles(),next=context.showFiles('other');
 requests[2].resolve({items:[{name:'new',path:'new',isDirectory:false}],total:1,nextOffset:null,snapshot:'two'});await next;
 requests[1].resolve({items:[{name:'stale',path:'stale',isDirectory:false}],total:2,nextOffset:null,snapshot:'one'});await more;
 assert.equal(get('#file-list').children.length,1);assert.equal(get('#file-page-status').textContent,'已显示 1 / 1 项');
});
test('transient failures preserve the cursor; changed snapshots require refresh',async()=>{
 const elems=new Map();class Element{constructor(){this.children=[];this.handlers={};this.classList={add(){},remove(){},contains(){return false}};}addEventListener(k,f){this.handlers[k]=f}append(...x){this.children.push(...x)}replaceChildren(){this.children=[]}}
 const get=id=>{if(!elems.has(id))elems.set(id,new Element());return elems.get(id)},requests=[];
 const state={current:{id:'s',workspace:'root'},settings:{}},api={listWorkspacePage:(p,s,o)=>new Promise((resolve,reject)=>requests.push({o,resolve,reject}))};
 const source=fs.readFileSync('renderer/app.js','utf8'),body=source.slice(source.indexOf('let fileLocation=null'),source.indexOf('const cloudDialog='));
 const context={state,api,$:get,node:()=>new Element(),window:{workspaceEditor:{confirmDiscard:()=>true,close(){}}},document:{getElementById:get,createElement:()=>new Element(),body:new Element()},toast(){},errorText:String};
 vm.runInNewContext('let fileRequestSequence=0;'+body+';this.showFiles=showFiles;this.moreFiles=moreFiles',context);
 const initial=context.showFiles('root');requests[0].resolve({items:[{name:'one',path:'one'}],total:2,nextOffset:1,snapshot:'first'});await initial;
 const failed=context.moreFiles();requests[1].reject(Error('temporary'));await failed;assert.equal(get('#file-page-more').hidden,false);assert.match(get('#file-error').textContent,/temporary/);
 const retry=context.moreFiles();assert.equal(requests[2].o.offset,1);assert.equal(requests[2].o.snapshot,'first');requests[2].resolve({items:[{name:'two',path:'two'}],total:2,nextOffset:null});await retry;assert.equal(get('#file-list').children.length,2);
 const refresh=context.showFiles('root');requests[3].resolve({items:[{name:'one',path:'one'}],total:2,nextOffset:1,snapshot:'first'});await refresh;
 const changed=context.moreFiles();requests[4].resolve({changed:true});await changed;assert.equal(get('#file-page-more').hidden,true);assert.match(get('#file-error').textContent,/刷新/);
});
