'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const {fork} = require('node:child_process');
const {Terminal} = require('@xterm/headless');
const MAX_INPUT = 64 * 1024, MAX_OUTPUT = 4 * 1024 * 1024, OUTPUT_CHUNK = 16 * 1024, MAX_TERMINALS = 4, MAX_PARSER_ITEMS = 2048;

// Each terminal runs in its own helper. Terminating the helper is not a
// guarantee that every process spawned inside the pseudoterminal has exited.
function createWorkspacePty({forkImpl = fork, platform = process.platform, env = process.env, now = Date.now, startupTimeoutMs = 15000, parserFactory = options => new Terminal(options)} = {}) {
 if (!Number.isSafeInteger(startupTimeoutMs) || startupTimeoutMs < 1 || startupTimeoutMs > 120000) throw Error('终端启动超时设置无效');
 const terminals = new Map(); let closed = false;
 const validOwner = o => o && Number.isSafeInteger(o.windowId) && o.windowId > 0 && typeof o.sessionId === 'string' && /^[\w-]{1,128}$/.test(o.sessionId);
 const dimensions = (c,r) => Number.isInteger(c) && c>=2 && c<=500 && Number.isInteger(r) && r>=2 && r<=300;
 function owned(owner,id) { if(!validOwner(owner)||typeof id!=='string')throw Error('终端身份无效'); const e=terminals.get(id); if(!e||e.owner.windowId!==owner.windowId||e.owner.sessionId!==owner.sessionId)throw Error('终端不存在或不属于当前会话'); return e; }
 function send(e,msg){ if(!e.child.connected)throw Error('终端连接已关闭'); try { e.child.send(msg,err=>{if(err) e.emitEvent('error',{message:'终端通信失败'});}); }catch {throw Error('终端通信失败');} }
 function terminate(e){ if(e.stopping)return false; e.stopping=true; try { send(e,{type:'stop'}); }catch {e.stopping=false;throw Error('无法停止终端');} e.timer=setTimeout(()=>{e.emitEvent('error',{message:'终端停止超时，正在结束终端辅助进程'});try{e.child.kill();}catch{}},5000);e.timer.unref?.();return true; }
 function start({owner,cwd,cols,rows,emit}) {
  if(closed)throw Error('终端服务已关闭');
  if(platform!=='win32')throw Error('交互式终端目前仅支持 Windows');
  if(!validOwner(owner)||typeof cwd!=='string'||!path.isAbsolute(cwd)||cwd.includes('\0')||!dimensions(cols,rows)||typeof emit!=='function')throw Error('终端参数无效');
  if(terminals.size>=MAX_TERMINALS)throw Error('终端数量已达上限');
  const root=env.SystemRoot||env.SYSTEMROOT;if(!root)throw Error('无法定位系统 PowerShell');
  const exe=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const childEnv={};for(const [key,value] of Object.entries(env))if(!/(?:API_?KEY|TOKEN|SECRET|PASSWORD|AUTHORIZATION)/i.test(key)&&!/^LOCAL_(?:CLOUD|MCP|DELEGATION|BROWSER)/i.test(key))childEnv[key]=value;
  childEnv.ELECTRON_RUN_AS_NODE='1';
  let child;try {child=forkImpl(path.join(__dirname,'workspace-pty-helper.cjs'),[],{env:childEnv,stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});}catch{throw Error('无法启动终端辅助进程');}
  const id=crypto.randomUUID(),e={id,owner:{windowId:owner.windowId,sessionId:owner.sessionId},child,bytes:0,windowStart:now(),stopping:false,exitInfo:null,timer:null,startTimer:null,startTimedOut:false};
  try{e.parser=parserFactory({cols,rows,scrollback:0,allowProposedApi:true});}catch{try{child.kill();}catch{}throw Error('无法初始化终端解析器');}e.chain=Promise.resolve();e.queued=0;e.queuedItems=0;e.parserFailed=false;
  e.enqueue=(size,work,parsing=false)=>{if(e.parserFailed||e.queued+size>1024*1024||e.queuedItems>=MAX_PARSER_ITEMS){if(!e.parserFailed)e.emitEvent('error',{message:'终端模式同步失败，粘贴已禁用'});e.parserFailed=true;return Promise.reject(Error('终端模式同步失败，粘贴已禁用'));}e.queued+=size;e.queuedItems++;const run=e.chain.then(()=>{if(e.parserFailed)throw Error('终端模式同步失败，粘贴已禁用');return work();});e.chain=run.catch(()=>{if(parsing){if(!e.parserFailed)e.emitEvent('error',{message:'终端模式同步失败，粘贴已禁用'});e.parserFailed=true;}}).finally(()=>{e.queued-=size;e.queuedItems--;});return run;};
  e.emitEvent=(type,data={})=>{try{emit({id,sessionId:e.owner.sessionId,type,...data});}catch{}};
  terminals.set(id,e);
  child.on('message',msg=>{
   if(!msg||typeof msg!=='object')return;
   if(msg.type==='started'){if(e.startTimedOut||e.stopping)return;if(e.startTimer){clearTimeout(e.startTimer);e.startTimer=null;}e.emitEvent('started');return;}
   if(msg.type==='error'){e.emitEvent('error',{message:msg.message==='终端输出缓冲已满'?'终端输出缓冲已满，已请求停止':'终端运行失败'});return;}
   if(msg.type==='exit'){e.exitInfo={exitCode:Number.isInteger(msg.exitCode)?msg.exitCode:null,signal:Number.isInteger(msg.signal)?msg.signal:null};return;}
   if(msg.type!=='data'||typeof msg.data!=='string')return;
   if(now()-e.windowStart>=1000){e.windowStart=now();e.bytes=0;}
   const bytes=Buffer.byteLength(msg.data,'utf8');if(e.bytes+bytes>MAX_OUTPUT){e.emitEvent('error',{message:'终端输出速度超过上限，已请求停止'});try{terminate(e);}catch{e.emitEvent('error',{message:'终端停止失败，请手动检查进程'});}return;}
   e.bytes+=bytes;for(let offset=0;offset<msg.data.length;){let end=Math.min(offset+OUTPUT_CHUNK,msg.data.length);if(end<msg.data.length&&/[\uD800-\uDBFF]/.test(msg.data[end-1]))end--;const chunk=msg.data.slice(offset,end);e.emitEvent('data',{data:chunk});e.enqueue(Buffer.byteLength(chunk,'utf8'),()=>new Promise((resolve,reject)=>{let expired=false;const timer=setTimeout(()=>{expired=true;reject(Error('终端模式解析超时'));},5000);timer.unref?.();try{e.parser.write(chunk,()=>{clearTimeout(timer);if(!expired)resolve();});}catch(err){clearTimeout(timer);reject(err);}}),true).catch(()=>{});offset=end;}
  });
  let ended=false;const finish=(code)=>{if(ended)return;ended=true;if(e.timer)clearTimeout(e.timer);if(e.startTimer)clearTimeout(e.startTimer);terminals.delete(id);e.chain.finally(()=>e.parser.dispose());if(!e.exitInfo&&!e.startTimedOut)e.emitEvent('error',{message:'终端辅助进程意外退出'});e.emitEvent('exit',e.exitInfo||{exitCode:null,signal:null});};
  child.on('error',()=>{e.emitEvent('error',{message:'终端辅助进程启动失败'});finish(null);});child.on('close',finish);
  e.startTimer=setTimeout(()=>{e.startTimer=null;e.startTimedOut=true;e.stopping=true;e.emitEvent('error',{message:'终端启动超时，正在结束终端辅助进程'});try{child.kill();}catch{e.emitEvent('error',{message:'终端辅助进程停止失败，请手动检查进程'});}},startupTimeoutMs);e.startTimer.unref?.();
  try {send(e,{type:'start',exe,cwd,cols,rows});}catch{clearTimeout(e.startTimer);terminals.delete(id);try{child.kill();}catch{}throw Error('无法启动终端辅助进程');}
  return {id};
 }
 function write({owner,id,data}) {const e=owned(owner,id);if(e.stopping)throw Error('终端正在停止');if(typeof data!=='string'||Buffer.byteLength(data,'utf8')>MAX_INPUT)throw Error('终端输入过大或无效');if(e.pastes)return e.enqueue(Buffer.byteLength(data,'utf8'),()=>{if(owned(owner,id)!==e||e.stopping)throw Error('终端已关闭');send(e,{type:'write',data});});send(e,{type:'write',data});}
 function paste({owner,id,data}) {const e=owned(owner,id);if(e.stopping||typeof data!=='string'||!data||data.length>131072)throw Error('终端粘贴无效');const value=data.replace(/\r?\n/g,'\r');e.pastes=(e.pastes||0)+1;return e.enqueue(Buffer.byteLength(value,'utf8'),()=>{if(owned(owner,id)!==e||e.stopping)throw Error('终端已关闭');const output=e.parser.modes.bracketedPasteMode?'\x1b[200~'+value+'\x1b[201~':value;if(Buffer.byteLength(output,'utf8')>MAX_INPUT)throw Error('粘贴内容超过 64 KiB，请分段粘贴');send(e,{type:'write',data:output});}).finally(()=>e.pastes--);}
 function resize({owner,id,cols,rows}) {const e=owned(owner,id);if(e.stopping)throw Error('终端正在停止');if(!dimensions(cols,rows))throw Error('终端尺寸无效');e.enqueue(0,()=>e.parser.resize(cols,rows),true).catch(()=>{});send(e,{type:'resize',cols,rows});}
 function stop({owner,id}) {return terminate(owned(owner,id));}
 function closeOwner(owner){if(!validOwner(owner))throw Error('终端身份无效');const failed=[];for(const e of terminals.values())if(e.owner.windowId===owner.windowId&&e.owner.sessionId===owner.sessionId){try{terminate(e);}catch{failed.push(e.id);}}return {failed};}
 function close(){closed=true;const failed=[];for(const e of terminals.values())try{terminate(e);}catch{failed.push(e.id);}return {failed};}
 return {start,write,paste,resize,stop,closeOwner,close};
}
module.exports={createWorkspacePty,MAX_INPUT,MAX_OUTPUT,MAX_TERMINALS,MAX_PARSER_ITEMS};
