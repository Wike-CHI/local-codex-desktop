'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {runtimeRoot,electronPath,maxPythonPath}=require('./runtime-paths.cjs');
const ROOT=path.resolve(__dirname,'..');
const markerPath=(root=ROOT)=>path.join(runtimeRoot(root),'installation-complete.json');
function fingerprint(root=ROOT){
 const runtime=runtimeRoot(root),targets={
  modules:path.join(root,'node_modules'),
  electronDir:path.dirname(electronPath(root)),
  electron:electronPath(root),
  icu:path.join(path.dirname(electronPath(root)),'icudtl.dat'),
  venv:path.join(runtime,'max-agent-venv'),
  python:maxPythonPath(root)
 };
 const out={version:1,targets:{}};
 for(const [name,p] of Object.entries(targets)){
  const s=fs.lstatSync(p,{bigint:true}),directory=['modules','electronDir','venv'].includes(name);
  if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile()))throw Error('安装目录或文件无效');
  out.targets[name]={dev:String(s.dev),ino:String(s.ino),birthtimeNs:String(s.birthtimeNs)};
 }
 out.lockSha256=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'package-lock.json'))).digest('hex');
 out.pythonLockSha256=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'vendor','max-agent','desktop-requirements.lock'))).digest('hex');
 return out;
}
function verify(root=ROOT){
 try {const p=markerPath(root),s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size>8192)return false;
  const saved=JSON.parse(fs.readFileSync(p,'utf8'));return JSON.stringify(saved)===JSON.stringify(fingerprint(root));
 } catch{return false;}
}
function write(root=ROOT){
 const target=markerPath(root),temp=target+'.'+crypto.randomUUID()+'.tmp',data=JSON.stringify(fingerprint(root));
 let fd,created=false;
 try{fd=fs.openSync(temp,'wx',0o600);created=true;fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  if(fs.existsSync(target))throw Error('安装完成标记已存在');
  fs.renameSync(temp,target);created=false;
 } finally {if(fd!==undefined)fs.closeSync(fd);if(created)try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e;}}
}
if(require.main===module){try{if(process.argv[2]!=='--write')throw Error('无效命令');write();}catch(e){console.error('无法创建安装完成标记：'+e.message);process.exitCode=1;}}
module.exports={markerPath,fingerprint,verify,write};
