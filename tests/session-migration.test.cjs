'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
test('旧会话仅迁移一次，原始文件保留且删除后不会复活',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'session-migrate-')),file=path.join(dir,'sessions.json');const old=[{id:'legacy',title:'旧会话',createdAt:'2020-01-01T00:00:00Z',updatedAt:'2020-01-01T00:00:00Z',messages:[{role:'user',content:'保留'}],threadId:null}];fs.writeFileSync(file,JSON.stringify(old));let store;
 try{store=new Store(dir);assert.deepEqual(store.get('legacy'),old[0]);store.remove('legacy');store.close();store=new Store(dir);assert.equal(store.get('legacy'),null);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),old);}finally{store?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('旧会话损坏不会被当成空数据导入覆盖',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'session-invalid-'));fs.writeFileSync(path.join(dir,'sessions.json'),'{broken');try{assert.throws(()=>new Store(dir),/无法读取/);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
