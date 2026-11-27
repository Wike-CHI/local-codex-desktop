'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

// The fingerprint detects directory changes between pages so an offset cannot
// silently skip or duplicate entries when files are added or removed.
function listDirectory(dir,{offset=0,snapshot}={}){
 if(!Number.isSafeInteger(offset)||offset<0)throw Error('目录分页位置无效');
 if(offset>0&&(typeof snapshot!=='string'||!/^[a-f0-9]{64}$/.test(snapshot)))throw Error('目录分页状态无效，请刷新');
 const entries=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>!e.isSymbolicLink())
  .map(e=>({name:e.name,path:path.join(dir,e.name),isDirectory:e.isDirectory()}))
  .sort((a,b)=>Number(b.isDirectory)-Number(a.isDirectory)||(a.name<b.name?-1:a.name>b.name?1:0));
 const fingerprint=crypto.createHash('sha256').update(JSON.stringify(entries.map(e=>[e.name,e.isDirectory]))).digest('hex');
 if(offset>0&&snapshot!==fingerprint){const error=Error('目录内容已变化，请刷新后重新浏览');error.code='WORKSPACE_DIRECTORY_CHANGED';throw error;}
 if(offset>entries.length)throw Error('目录分页位置无效，请刷新');
 const items=entries.slice(offset,offset+1000),next=offset+items.length;
 return {items,total:entries.length,nextOffset:next<entries.length?next:null,snapshot:fingerprint};
}
module.exports={listDirectory};
