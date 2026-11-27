'use strict';
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');

function startMaxKernel({python,userDataDir,sourceDir}){
  if(!path.isAbsolute(python)||!fs.existsSync(python))throw new Error('MAX 内核运行环境不存在，请检查 Python 安装');
  const allowed=new Set(['PATH','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)','HOMEDRIVE','HOMEPATH']);
  const env={};for(const [key,value] of Object.entries(process.env))if(allowed.has(key.toUpperCase())&&typeof value==='string')env[key]=value;
  env.PYTHONUTF8='1';env.PYTHONPATH=path.join(sourceDir,'src');env.MAX_AGENT_DB_PATH=path.join(userDataDir,'max-agent.sqlite3');env.MAX_AGENT_AER_DIR=path.join(userDataDir,'aer');
  const child=spawn(python,['-u','-m','max_agent.desktop_bridge'],{cwd:sourceDir,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const pending=new Map();let sequence=0,buffer='',diagnostics='',failure=null,closed=false;
  const fail=error=>{if(failure)return;failure=error;for(const item of pending.values()){clearTimeout(item.timer);item.reject(error);}pending.clear();};
  child.on('error',error=>fail(new Error(`MAX 内核启动失败：${error.message}`)));
  child.stdin.on('error',error=>fail(new Error(`MAX 内核连接失败：${error.message}`)));
  child.on('exit',(code,signal)=>fail(new Error(`MAX 内核进程退出（${signal||code}）${diagnostics?`：${diagnostics.slice(-1000)}`:''}`)));
  child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk.toString()).slice(-4096);});
  child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{buffer+=chunk;if(buffer.length>16*1024*1024){fail(new Error('MAX 内核响应过大'));child.kill();return;}let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);let reply;try{reply=JSON.parse(line);}catch{fail(new Error('MAX 内核返回了无效数据'));child.kill();return;}const entry=pending.get(reply.id);if(!entry)continue;pending.delete(reply.id);clearTimeout(entry.timer);if(reply.ok)entry.resolve(reply.result);else entry.reject(new Error(String(reply.error||'MAX 内核请求失败')));}});
  function call(method,params={},timeout=30000){if(failure||closed)return Promise.reject(failure||new Error('MAX 内核已关闭'));if(typeof method!=='string'||!params||typeof params!=='object'||Array.isArray(params))return Promise.reject(new Error('MAX 请求无效'));return new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`MAX 内核请求超时：${method}`));},timeout);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,method,params})+'\n',error=>{if(error&&pending.has(id)){pending.delete(id);clearTimeout(timer);reject(error);}});});}
  return {call,get healthy(){return !failure&&!closed;},close(){if(closed)return;closed=true;fail(new Error('MAX 内核已关闭'));child.kill();}};
}
module.exports={startMaxKernel};
