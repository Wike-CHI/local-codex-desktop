'use strict';
const fs=require('node:fs');
const path=require('node:path');

function validateName(name) {
 if(typeof name!=='string'||!name||name.length>255||name==='.'||name==='..'||
    /[\\/<>:"|?*\x00-\x1f]/.test(name)||/[. ]$/.test(name)||
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))
  throw new Error('名称无效：请使用单层文件名，不能包含路径、特殊字符或 Windows 保留名称');
 return name;
}

// The caller resolves the parent against the workspace. This path-based check
// is not a security boundary against concurrent renames or junction replacement:
// the parent can be swapped after resolution and before creation. Exclusive
// creation still prevents overwriting an existing destination.
function createEntry(parent,name,kind) {
 validateName(name);
 if(!['file','directory'].includes(kind))throw new Error('创建类型无效');
 const target=path.join(parent,name);
 try {
  if(kind==='directory')fs.mkdirSync(target);
  else {const fd=fs.openSync(target,'wx');fs.closeSync(fd);}
 } catch(error) {
  if(error.code==='EEXIST')throw new Error('同名文件或文件夹已存在');
  throw error;
 }
 return {path:target,name,isDirectory:kind==='directory'};
}
module.exports={validateName,createEntry};
