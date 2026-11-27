'use strict';
const {spawn}=require('node:child_process');
const http=require('node:http');
const crypto=require('node:crypto');
const path=require('node:path');

function validReaLaunch(command,args){
  if(typeof command!=='string'||!path.isAbsolute(command)||!Array.isArray(args))return false;
  const windowsNode=path.basename(command).toLowerCase()==='node.exe'&&args.length===2&&args[1]==='mcp'&&typeof args[0]==='string'&&path.isAbsolute(args[0])&&/[\\/]rea-agents[\\/]scripts[\\/]rea\.mjs$/i.test(args[0]);
  const systemRoot=process.env.SystemRoot||process.env.SYSTEMROOT;
  const wsl=systemRoot&&path.normalize(command).toLowerCase()===path.join(systemRoot,'System32','wsl.exe').toLowerCase();
  const linuxPath=p=>typeof p==='string'&&path.posix.isAbsolute(p)&&p===path.posix.normalize(p)&&!/[\x00-\x1f]/.test(p);
  const user=typeof args[3]==='string'&&/^[a-z_][a-z0-9_-]{0,31}$/.test(args[3])&&args[3]!=='root';
  const kali=wsl&&args.length===8&&args[0]==='-d'&&args[1]==='kali-linux'&&args[2]==='-u'&&user&&args[4]==='--exec'&&linuxPath(args[5])&&path.posix.basename(args[5])==='node'&&linuxPath(args[6])&&args[6].endsWith('/rea-agents/scripts/rea.mjs')&&args[7]==='mcp';
  return Boolean(windowsNode||kali);
}

// This bridge is created only by the trusted main process. The HTTP endpoint
// never accepts a command or environment and is bound to loopback only.
async function startReaBridge({command,args,env,startupTimeoutMs=30000,requestTimeoutMs=450000,beforeTool}){
  if(!validReaLaunch(command,args))throw new Error('REA 启动配置无效');
  if(!env||typeof env!=='object'||Array.isArray(env))throw new Error('REA 环境配置无效');
  if(beforeTool!==undefined&&typeof beforeTool!=='function')throw new Error('REA 前置检查无效');
  const child=spawn(command,args,{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const token=crypto.randomBytes(32).toString('hex');
  let output='',diagnostics='',failure=null,sequence=0,closed=false;
  const pending=new Map();
  const activeIds=new Map();
  const fail=error=>{if(failure)return;failure=error;for(const {reject,timer} of pending.values()){clearTimeout(timer);reject(error);}pending.clear();};
  child.on('error',error=>fail(new Error(`REA 启动失败：${error.message}`)));
  child.stdin.on('error',error=>fail(new Error(`REA 连接失败：${error.message}`)));
  child.on('exit',(code,signal)=>fail(new Error(`REA 进程已退出（${signal||code}）${diagnostics?`：${diagnostics.slice(-1000)}`:''}`)));
  child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk.toString()).slice(-4096);});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    output+=chunk;if(output.length>128*1024*1024){fail(new Error('REA 响应过大'));child.kill();return;}
    let i;while((i=output.indexOf('\n'))>=0){const line=output.slice(0,i);output=output.slice(i+1);let message;try{message=JSON.parse(line);}catch{fail(new Error('REA 返回了无效的 JSON-RPC 数据'));child.kill();return;}
      if(message.id===undefined||!pending.has(message.id))continue;
      const item=pending.get(message.id);pending.delete(message.id);clearTimeout(item.timer);item.resolve(message);
    }
  });
  function request(message,timeout=requestTimeoutMs){
    if(failure||closed)return Promise.reject(failure||new Error('REA 桥接已关闭'));
    const id=++sequence;
    return new Promise((resolve,reject)=>{
      const original=message.id;
      if(original!==undefined){if(activeIds.has(original)){reject(new Error('MCP 请求 ID 已在使用'));return;}activeIds.set(original,id);}
      const cleanup=()=>{if(original!==undefined)activeIds.delete(original);};
      const timer=setTimeout(()=>{pending.delete(id);cleanup();reject(new Error(`REA 请求超时：${message.method}`));},timeout);
      pending.set(id,{resolve:value=>{cleanup();resolve(value);},reject:error=>{cleanup();reject(error);},timer});
      child.stdin.write(JSON.stringify({...message,jsonrpc:'2.0',id})+'\n',error=>{if(error&&pending.has(id)){pending.delete(id);clearTimeout(timer);cleanup();reject(error);}});
    });
  }
  function notify(message){if(failure||closed)throw failure||new Error('REA 桥接已关闭');child.stdin.write(JSON.stringify(message)+'\n');}
  let initialization;
  try{
    const init=await request({method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'local-codex-rea-bridge',version:'1.0'}}},startupTimeoutMs);
    if(init.error||!init.result)throw new Error(`REA 初始化失败：${JSON.stringify(init.error||'空响应')}`);
    initialization=init.result;
    notify({jsonrpc:'2.0',method:'notifications/initialized'});
  }catch(error){closed=true;child.kill();throw error;}
  const server=http.createServer(async(req,res)=>{
    if(req.url!==`/${token}`){res.writeHead(404).end();return;}
    if(req.method!=='POST'){res.writeHead(405).end();return;}
    let body='';
    try{
      for await(const chunk of req){body+=chunk;if(body.length>4*1024*1024)throw new Error('请求过大');}
      const msg=JSON.parse(body);
      if(!msg||Array.isArray(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')throw new Error('无效的 MCP 请求');
      if(failure)throw failure;
      if(msg.id===undefined){if(msg.method==='notifications/cancelled'){const id=activeIds.get(msg.params?.requestId);if(id!==undefined)notify({...msg,params:{...msg.params,requestId:id}});}else if(msg.method!=='notifications/initialized')notify(msg);res.writeHead(202).end();return;}
      res.once('close',()=>{if(res.writableEnded)return;const id=activeIds.get(msg.id);if(id===undefined)return;const item=pending.get(id);if(!item)return;try{notify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id,reason:'HTTP client disconnected'}});}catch{}pending.delete(id);clearTimeout(item.timer);item.reject(new Error('MCP 客户端已断开'));});
      let reply;
      if(msg.method==='initialize')reply={jsonrpc:'2.0',id:msg.id,result:initialization};
      else{if(msg.method==='tools/call'&&beforeTool){if(typeof msg.params?.name!=='string'||!msg.params.name)throw new Error('REA 工具名称无效');await beforeTool(`rea.${msg.params.name}`);if(res.destroyed||closed)return;}reply=await request(msg);reply.id=msg.id;}
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(reply));
    }catch(error){if(res.destroyed)return;if(!res.headersSent)res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:error.message}));}
  });
  try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}catch(error){closed=true;child.kill();throw error;}
  return {url:`http://127.0.0.1:${server.address().port}/${token}`,get healthy(){return !closed&&!failure;},async close(){if(closed)return;closed=true;fail(new Error('REA 桥接已关闭'));child.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
module.exports={startReaBridge,validReaLaunch};
