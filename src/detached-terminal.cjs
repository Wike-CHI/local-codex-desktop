'use strict';
const path=require('node:path');

// The selected session and PTY owner live solely in the main process.
function registerDetachedTerminals({ipcMain,BrowserWindow,Menu,getMain,store,workspacePath,terminal,protectProcessTree,reportCleanup=()=>{},retryDelayMs=1000,stopTimeoutMs=8000}){
 const owners=new Map();
 const cleanupBlocked=owner=>[...owners.values()].some(item=>item!==owner&&item.cleanupError);
 function checkCleanup(owner){if(cleanupBlocked(owner))throw Error('先前独立终端停止失败，请检查终端进程并重启工作台');}
 function senderOwner(event){
  const owner=owners.get(event.sender.id);
  if(!owner||owner.sender!==event.sender||event.senderFrame!==event.sender.mainFrame||owner.window.isDestroyed()||owner.closed)throw Error('终端窗口身份无效');
  return owner;
 }
 function release(owner){clearTimeout(owner.cleanupTimer);if(owners.get(owner.sender.id)===owner)owners.delete(owner.sender.id);}
 function cleanupFailed(owner){if(owner.ended||owner.cleanupError)return;owner.cleanupError=true;try{reportCleanup('独立终端停止失败或未确认退出，终端进程可能仍在运行。请检查该终端及其启动的进程，再重启工作台。');}catch{}}
 function attemptStop(owner){
  if(owner.ended||!owner.id){release(owner);return;}
  try{terminal.stop({owner:{windowId:owner.sender.id,sessionId:owner.sessionId},id:owner.id});if(owner.ended){release(owner);return;}owner.stopRequested=true;owner.cleanupTimer=setTimeout(()=>cleanupFailed(owner),stopTimeoutMs);owner.cleanupTimer.unref?.();}
  catch{
   if(owner.ended){release(owner);return;}
   owner.cleanupAttempts=(owner.cleanupAttempts||0)+1;
   if(owner.cleanupAttempts>=3){cleanupFailed(owner);return;}
   owner.cleanupTimer=setTimeout(()=>attemptStop(owner),retryDelayMs);owner.cleanupTimer.unref?.();
  }
 }
 function stop(owner){
  if(owner.closed)return;
  owner.closed=true;clearTimeout(owner.readyTimer);
  attemptStop(owner);
 }
 function openSession(session){
  try{checkCleanup();}catch(error){try{reportCleanup(error.message);}catch{}return;}
  if(!store.get(session.id))return;
  const title=String(session.title||'未命名会话').replace(/[\r\n\t\x00-\x1f]/g,' ').slice(0,80);
  const window=new BrowserWindow({width:900,height:600,minWidth:480,minHeight:280,title:`终端 — ${title} (${session.id})`,backgroundColor:'#121713',webPreferences:{preload:path.join(__dirname,'detached-terminal-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  const owner={window,sender:window.webContents,sessionId:session.id,id:null,starting:false,ready:false,ended:false,closed:false,queue:[],bytes:0};owners.set(owner.sender.id,owner);
  const main=getMain(),onMainClosed=()=>{if(!window.isDestroyed())window.close();};
  if(main&&!main.isDestroyed())main.once('closed',onMainClosed);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.once('did-finish-load',()=>{owner.loaded=true;});
  window.webContents.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{if(owner.loaded&&mainFrame&&!inPlace)stop(owner);});
  window.on('page-title-updated',event=>event.preventDefault());
  window.webContents.once('render-process-gone',()=>stop(owner));
  window.on('closed',()=>{main?.removeListener('closed',onMainClosed);stop(owner);});
  window.loadFile(path.join(__dirname,'../renderer/detached-terminal.html')).catch(()=>{if(!window.isDestroyed())window.close();});
 }
 ipcMain.handle('detached-terminal:choose',event=>{
  const main=getMain();if(!main||main.isDestroyed()||event.sender!==main.webContents||event.senderFrame!==main.webContents.mainFrame)throw Error('只能从工作台选择会话');
  checkCleanup();
  const sessions=store.list().slice(0,100);
  if(!sessions.length)throw Error('请先新建会话');
  const menu=Menu.buildFromTemplate(sessions.map(s=>({label:`${String(s.title||'未命名会话').replace(/[\r\n\t\x00-\x1f]/g,' ').slice(0,60)} (${s.id})`,click:()=>openSession(s)})));
  menu.popup({window:main});return true;
 });
 ipcMain.handle('detached-terminal:bootstrap',async event=>{
  const owner=senderOwner(event);checkCleanup(owner);if(owner.starting||owner.id)throw Error('终端已启动');owner.starting=true;
  try{
   const cwd=await workspacePath(undefined,owner.sessionId);if(owner.closed)throw Error('终端窗口已关闭');checkCleanup(owner);
   if(process.platform==='win32')await protectProcessTree();if(owner.closed)throw Error('终端窗口已关闭');checkCleanup(owner);
   const result=terminal.start({owner:{windowId:owner.sender.id,sessionId:owner.sessionId},cwd,cols:80,rows:24,emit:data=>{
    if(data.type==='exit'&&owner.closed){owner.ended=true;try{if(owner.overflow&&!owner.window.isDestroyed()&&!owner.sender.isDestroyed())owner.sender.send('detached-terminal:event',{type:'exit'});}finally{release(owner);}return;}
    if(owner.closed||owner.sender.isDestroyed()||data.type==='started')return;
    const message=data.type==='data'?{type:'data',text:data.data}:data.type==='exit'?{type:'exit',exitCode:data.exitCode}:{type:'error',message:data.message||'终端错误'};
    if(data.type==='exit')owner.ended=true;
    if(!owner.ready){owner.bytes+=Buffer.byteLength(message.text||message.message||'','utf8');if(owner.bytes>1024*1024||owner.queue.length>=1024){owner.queue=[];owner.overflow=true;owner.sender.send('detached-terminal:event',{type:'error',message:'终端启动输出超限，正在请求停止，退出尚未确认'});if(owner.id)stop(owner);return;}owner.queue.push(message);}else owner.sender.send('detached-terminal:event',message);
   }});
   owner.id=result.id;if(owner.overflow){stop(owner);throw Error('终端启动输出超限，正在请求停止，退出尚未确认');}owner.readyTimer=setTimeout(()=>{if(!owner.ready){stop(owner);if(!owner.window.isDestroyed())owner.window.close();}},10000);owner.readyTimer.unref?.();return {title:owner.window.getTitle()};
  }finally{owner.starting=false;}
 });
 ipcMain.handle('detached-terminal:ready',event=>{const owner=senderOwner(event);if(!owner.id||owner.ready)throw Error('终端未启动');clearTimeout(owner.readyTimer);owner.ready=true;for(const m of owner.queue)owner.sender.send('detached-terminal:event',m);owner.queue=[];owner.bytes=0;});
 ipcMain.handle('detached-terminal:write',(event,{data}={})=>{const owner=senderOwner(event);if(!owner.ready||owner.ended)throw Error('终端未就绪');return terminal.write({owner:{windowId:owner.sender.id,sessionId:owner.sessionId},id:owner.id,data});});
 ipcMain.handle('detached-terminal:paste',(event,{data}={})=>{const owner=senderOwner(event);if(!owner.ready||owner.ended)throw Error('终端未就绪');return terminal.paste({owner:{windowId:owner.sender.id,sessionId:owner.sessionId},id:owner.id,data});});
 ipcMain.handle('detached-terminal:resize',(event,{cols,rows}={})=>{const owner=senderOwner(event);if(!owner.ready||owner.ended)throw Error('终端未就绪');terminal.resize({owner:{windowId:owner.sender.id,sessionId:owner.sessionId},id:owner.id,cols,rows});});
}
module.exports={registerDetachedTerminals};
