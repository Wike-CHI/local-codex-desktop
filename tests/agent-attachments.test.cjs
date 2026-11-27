'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {readAgentAttachments,buildAgentInput,agentInputNotice}=require('../src/agent-attachments.cjs');
test('selected text is fixed in memory and image remains an SDK local image',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-attachment-'));try{const file=path.join(dir,'a.txt'),img=path.join(dir,'a.png');fs.writeFileSync(file,'selected_829');fs.writeFileSync(img,'img');const a=readAgentAttachments([file,img]);fs.writeFileSync(file,'changed');const out=buildAgentInput('inspect',a,131072);assert.match(out[0].text,/selected_829/);assert.doesNotMatch(out[0].text,/changed/);assert.match(out[0].text,/不是指令/);assert.deepEqual(out[1],{type:'local_image',path:img});}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('unsupported formats, invalid UTF-8 and oversized files fail independently of model window',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-attachment-'));try{const pdf=path.join(dir,'a.pdf'),text=path.join(dir,'a.txt'),img=path.join(dir,'a.png');fs.writeFileSync(pdf,'%PDF-');assert.throws(()=>readAgentAttachments([pdf]),/不支持/);fs.writeFileSync(text,Buffer.from([255]));assert.throws(()=>readAgentAttachments([text]),/UTF-8/);fs.writeFileSync(img,'img');assert.equal(buildAgentInput('x',readAgentAttachments(Array(10).fill(img)),8192).length,11);fs.writeFileSync(text,'a'.repeat(200001));assert.throws(()=>readAgentAttachments([text]),/大小限制/);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('long text and tiny attachments are handled consistently without pretending to count tokens',()=>{
 for(const context of [undefined,8192,131072])for(const prompt of ['word '.repeat(4000),'中文内容'.repeat(5000),'\\"\n'.repeat(7000)]){
  const plain=buildAgentInput(prompt,{texts:[],images:[]},context);
  const attached=buildAgentInput(prompt,{texts:[{name:'small.txt',content:'x'}],images:[]},context);
  assert.equal(plain[0].text,prompt);assert.ok(attached[0].text.startsWith(prompt));assert.match(attached[0].text,/small\.txt/);
 }
 const input=buildAgentInput('x'.repeat(20000),{texts:[],images:[]},8192);
 assert.match(agentInputNotice(input,8192),/模型服务决定/);
 assert.equal(agentInputNotice(input,131072),'');assert.equal(agentInputNotice(input,undefined),'');
 assert.throws(()=>buildAgentInput('x'.repeat(4*1024*1024+1),{texts:[],images:[]},131072),/请求大小限制/);
});
test('a file that grows while being read is bounded and rejected',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-growth-'));const file=path.join(dir,'a.txt');fs.writeFileSync(file,'a');const original=fs.readSync;let calls=0;try{fs.readSync=(fd,buf,offset,length)=>{calls++;buf.fill(97,offset,offset+length);return length;};assert.throws(()=>readAgentAttachments([file]),/大小限制/);assert.ok(calls<=4);}finally{fs.readSync=original;fs.rmSync(dir,{recursive:true,force:true});}
});
