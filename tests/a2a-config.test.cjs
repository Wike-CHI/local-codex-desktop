'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {A2aConfig}=require('../src/a2a-config.cjs');
const {createTransport}=require('../src/a2a-transport.cjs');
test('connections persist encrypted, bind revisions and never reuse credentials at another endpoint',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-config-')),file=path.join(root,'config.enc');
 const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s.split('').reverse().join('')),decryptString:b=>b.toString().split('').reverse().join('')};
 try{let db=new A2aConfig(file,storage);const a=db.save({name:'First',url:'https://example.test/a2a',apiKey:'example-private-value'});assert.equal(a.hasApiKey,true);assert.ok(!fs.readFileSync(file,'utf8').includes('example-private-value'));db=new A2aConfig(file,storage);assert.equal(db.list()[0].hasApiKey,true);assert.equal(db.resolve(a.id,a.revision).bearer,'example-private-value');const b=db.save({id:a.id,name:'Updated',url:'https://other.test/a2a'});assert.equal(b.hasApiKey,false);assert.throws(()=>db.resolve(a.id,a.revision),{code:'A2A_CONNECTION_CHANGED'});assert.equal(db.resolve(b.id,b.revision).bearer,'');assert.throws(()=>db.save({name:'bad',url:'http://example.test/'}),/HTTPS/);assert.throws(()=>db.save({name:'bad',url:'https://u:p@example.test/'}),/凭据/);db.remove(b.id);assert.deepEqual(db.list(),[]);assert.throws(()=>db.resolve(b.id,b.revision),{code:'A2A_CONNECTION_CHANGED'});}
 finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('configuration and transport share Bearer header validation',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-header-'));
 const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 try{const db=new A2aConfig(path.join(root,'config.enc'),storage);for(const key of ['x\0y','x\ry','x\ny','密钥','abc def','abc=def']){assert.throws(()=>db.save({name:'x',url:'http://127.0.0.1/',apiKey:key}),/凭据格式无效/);assert.throws(()=>createTransport({url:'http://127.0.0.1/',bearer:key}),/凭据格式无效/);}for(const key of ['', 'abc-._~+/==']){const saved=db.save({name:'x',url:'http://127.0.0.1/',apiKey:key});assert.equal(db.resolve(saved.id,saved.revision).bearer,key);assert.doesNotThrow(()=>createTransport({url:'http://127.0.0.1/',bearer:key}));}}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('Agent Card address is explicit, validated, and bound to configuration revision',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2a-card-settings-'));
 const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 try{
  const db=new A2aConfig(path.join(root,'config.enc'),storage);
  const first=db.save({name:'agent',url:'https://agent.example/rpc',cardUrl:'https://cards.example/card',apiKey:'synthetic-key'});
  assert.equal(db.list()[0].cardUrl,'https://cards.example/card');
  assert.equal(db.resolve(first.id,first.revision).cardUrl,'https://cards.example/card');
  for(const cardUrl of ['http://remote.example/card','https://u:p@example.test/card','https://example.test/card?token=secret'])assert.throws(()=>db.save({id:first.id,name:'agent',url:first.url,cardUrl}),/Agent Card/);
  const second=db.save({id:first.id,name:'agent',url:first.url,cardUrl:'http://127.0.0.1:1234/card'});
  assert.throws(()=>db.resolve(first.id,first.revision),{code:'A2A_CONNECTION_CHANGED'});
  assert.equal(db.resolve(second.id,second.revision).bearer,'synthetic-key');
  assert.equal(db.resolve(second.id,second.revision).cardUrl,'http://127.0.0.1:1234/card');
  const third=db.save({id:second.id,name:'agent',url:'https://other.example/rpc'});
  assert.equal(db.resolve(third.id,third.revision).cardUrl,'');
  assert.equal(db.resolve(third.id,third.revision).bearer,'');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
