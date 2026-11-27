'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createEntry}=require('../src/workspace-create.cjs');
test('creates only a new single-level entry and never overwrites',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'desktop-create-'));
 try{
  const file=createEntry(root,'hello.js','file');assert.equal(fs.readFileSync(file.path,'utf8'),'');
  fs.writeFileSync(file.path,'preserve');assert.throws(()=>createEntry(root,'hello.js','file'),/已存在/);assert.equal(fs.readFileSync(file.path,'utf8'),'preserve');
  assert.equal(fs.statSync(createEntry(root,'目录','directory').path).isDirectory(),true);
  for(const name of ['..','.','a/b','a\\b','a:secret','CON','NUL.txt','LPT¹.txt','a.','a ','bad*','bad\n'])assert.throws(()=>createEntry(root,name,'file'),/名称无效/);
  assert.throws(()=>createEntry(root,'test','invalid'),/类型/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
