'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {readFile,saveFile}=require('../src/workspace-editor.cjs');
test('editing persists text and rejects stale revisions and binary input',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-editor-'));try{
  const file=path.join(dir,'a.txt');fs.writeFileSync(file,'hello');const opened=readFile(file);
  const saved=saveFile(file,'你好',opened.revision);assert.equal(readFile(file).content,'你好');assert.equal(saved.revision,readFile(file).revision);
  fs.writeFileSync(file,'external');assert.throws(()=>saveFile(file,'overwrite',saved.revision),/外部修改/);assert.equal(fs.readFileSync(file,'utf8'),'external');
  fs.writeFileSync(file,Buffer.from([0xff,0xfe,0]));assert.throws(()=>readFile(file),/二进制/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('private target staging inherits no broader access and is locked until fully written',{skip:process.platform!=='win32',timeout:15000},async()=>{
 const {spawn,execFileSync}=require('node:child_process'),{once}=require('node:events'),crypto=require('node:crypto');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'editor-private-')),file=path.join(dir,'private.txt'),temp=path.join(dir,'pending.tmp');let child;
 try{fs.writeFileSync(file,'private-original');execFileSync('icacls.exe',[file,'/inheritance:r'],{stdio:'ignore'});execFileSync('icacls.exe',[file,'/grant',`${process.env.USERDOMAIN}\\${process.env.USERNAME}:(F)`],{stdio:'ignore'});
  const acl=x=>execFileSync('icacls.exe',[x],{encoding:'utf8'}).replaceAll(x,'').trim().split('\n').map(v=>v.trim()).sort().join('\n');const expected=acl(file),script=require('../src/workspace-editor.cjs')._windowsReplaceScript;
  child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,LOCAL_EDITOR_TARGET:file,LOCAL_EDITOR_TEMP:temp,LOCAL_EDITOR_REVISION:crypto.createHash('sha256').update('private-original').digest('hex'),LOCAL_EDITOR_CONTENT_HASH:crypto.createHash('sha256').update('new private content').digest('hex')},stdio:['pipe','ignore','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);
  for(let i=0;i<150&&!fs.existsSync(temp);i++)await new Promise(r=>setTimeout(r,50));assert.ok(fs.existsSync(temp),'staging file was not created');await new Promise(r=>setTimeout(r,150));assert.equal(child.exitCode,null,stderr);assert.equal(acl(temp),expected);assert.throws(()=>fs.openSync(temp,'r+'));
  const ended=once(child,'exit');child.stdin.end('new private content');const [code]=await ended;assert.equal(code,0,stderr);assert.equal(fs.readFileSync(file,'utf8'),'new private content');assert.equal(acl(file),expected);
 }finally{if(child&&child.exitCode===null)child.kill();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
test('save preserves Windows file ACL', {skip:process.platform!=='win32'},()=>{
 const {execFileSync}=require('node:child_process');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'editor-acl-'));
 try{const file=path.join(dir,'file.txt');fs.writeFileSync(file,'before');execFileSync('icacls.exe',[file,'/grant','*S-1-5-32-545:(R)'],{stdio:'ignore'});execFileSync('attrib.exe',['+h',file],{stdio:'ignore'});
  const acl=()=>execFileSync('icacls.exe',[file],{encoding:'utf8'}).replaceAll(file,'').trim();
  const sddl=()=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"[IO.File]::GetAccessControl($env:EDITOR_ACL_FILE).GetSecurityDescriptorSddlForm('All')"],{encoding:'utf8',env:{...process.env,EDITOR_ACL_FILE:file}}).trim();
  const before=acl(),beforeSddl=sddl(),attrib=()=>execFileSync('attrib.exe',[file],{encoding:'utf8'}).replaceAll(file,'').trim(),attributes=attrib(),read=readFile(file);saveFile(file,'after',read.revision);assert.ok(before);assert.equal(acl(),before);assert.equal(sddl(),beforeSddl);assert.equal(attrib(),attributes);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('failed replacement preserves original without temporary content',{skip:process.platform!=='win32'},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'editor-failure-')),old=process.env.SystemRoot;
 try{const file=path.join(dir,'file.txt');fs.writeFileSync(file,'original');const snapshot=readFile(file);process.env.SystemRoot=path.join(dir,'missing');assert.throws(()=>saveFile(file,'replacement',snapshot.revision),/无法安全替换/);assert.equal(fs.readFileSync(file,'utf8'),'original');assert.deepEqual(fs.readdirSync(dir),['file.txt']);}
 finally{if(old===undefined)delete process.env.SystemRoot;else process.env.SystemRoot=old;fs.rmSync(dir,{recursive:true,force:true});}
});
test('staged checksum failure does not replace the target',{skip:process.platform!=='win32'},()=>{
 const {spawnSync}=require('node:child_process'),crypto=require('node:crypto');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'editor-staging-'));
 try{const file=path.join(dir,'file.txt'),temp=path.join(dir,'temp');fs.writeFileSync(file,'original');const script=require('../src/workspace-editor.cjs')._windowsReplaceScript;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,LOCAL_EDITOR_TARGET:file,LOCAL_EDITOR_TEMP:temp,LOCAL_EDITOR_REVISION:crypto.createHash('sha256').update('original').digest('hex'),LOCAL_EDITOR_CONTENT_HASH:'0'.repeat(64)},input:'modified'});
  assert.notEqual(result.status,0);assert.equal(fs.readFileSync(file,'utf8'),'original');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
