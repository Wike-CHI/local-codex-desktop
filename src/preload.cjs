'use strict';
const {contextBridge,ipcRenderer}=require('electron');
const commandListeners=new Set();
function commandEvent(value){for(const listener of commandListeners)try{listener(value);}catch{}}
ipcRenderer.on('workspace:command-event',(_,event)=>commandEvent(event));
const terminalListeners=new Set();
let terminalBinding=null,terminalStarting=false,terminalPending=null;
function terminalEvent(value){for(const listener of terminalListeners)try{listener(value);}catch{}}
ipcRenderer.on('workspace:terminal-event',(_,event)=>{
 const binding=terminalBinding;
 if(!binding||event?.sessionId!==binding.sessionId||event?.terminalId!==binding.terminalId)return;
 if(event.type==='exit'){binding.active=false;terminalBinding=null;}
 terminalEvent(event);
});
function terminalWrite(binding,data,kind='输入'){
 if(!binding||binding!==terminalBinding||!binding.active||!binding.inputEnabled||typeof data!=='string'||!data)return;
 if(data.length>65536||new TextEncoder().encode(data).byteLength>65536){terminalEvent({type:'error',sessionId:binding.sessionId,terminalId:binding.terminalId,message:`${kind}内容超过 64 KiB，请分段${kind}。`});return;}
 ipcRenderer.invoke('workspace:terminal-write',{sessionId:binding.sessionId,terminalId:binding.terminalId,data}).catch(error=>terminalEvent({type:'error',sessionId:binding.sessionId,terminalId:binding.terminalId,message:String(error?.message||error).slice(0,500)}));
}
function terminalKey(event){
 if(event.isComposing||event.key==='Process'||event.key==='Dead'||event.metaKey)return null;
 if(event.getModifierState?.('AltGraph')&&Array.from(event.key).length===1)return event.key;
 const keys={Enter:'\r',Backspace:'\x7f',Tab:'\t',Escape:'\x1b',ArrowUp:'\x1b[A',ArrowDown:'\x1b[B',ArrowRight:'\x1b[C',ArrowLeft:'\x1b[D',Home:'\x1b[H',End:'\x1b[F',Insert:'\x1b[2~',Delete:'\x1b[3~',PageUp:'\x1b[5~',PageDown:'\x1b[6~',F1:'\x1bOP',F2:'\x1bOQ',F3:'\x1bOR',F4:'\x1bOS',F5:'\x1b[15~',F6:'\x1b[17~',F7:'\x1b[18~',F8:'\x1b[19~',F9:'\x1b[20~',F10:'\x1b[21~',F11:'\x1b[23~',F12:'\x1b[24~'};
 // xterm encodes navigation modifiers as 1 + Shift + 2*Alt + 4*Ctrl.
 // Leave other modified keys to the host rather than silently dropping modifiers.
 const modifier=1+(event.shiftKey?1:0)+(event.altKey?2:0)+(event.ctrlKey?4:0);
 const navigation={ArrowUp:'A',ArrowDown:'B',ArrowRight:'C',ArrowLeft:'D',Home:'H',End:'F'};
 const tilde={Insert:2,Delete:3,PageUp:5,PageDown:6};
 if(modifier>1&&Object.hasOwn(navigation,event.key))return `\x1b[1;${modifier}${navigation[event.key]}`;
 if(modifier>1&&Object.hasOwn(tilde,event.key))return `\x1b[${tilde[event.key]};${modifier}~`;
 if(event.key==='Tab'&&event.shiftKey&&!event.ctrlKey&&!event.altKey)return '\x1b[Z';
 if(/^F(?:[1-9]|1[0-2])$/.test(event.key)&&(event.shiftKey||event.altKey||event.ctrlKey))return null;
 if(event.ctrlKey){if(!event.altKey&&event.key.toLowerCase()==='v')return null;if(!event.altKey&&/^[a-z]$/i.test(event.key))return String.fromCharCode(event.key.toUpperCase().charCodeAt(0)-64);return null;}
 const value=keys[event.key]||(Array.from(event.key).length===1?event.key:null);
 return value&&event.altKey?'\x1b'+value:value;
}
window.addEventListener('DOMContentLoaded',()=>{
 const open=document.getElementById('detached-terminal-open');
 if(open)open.addEventListener('click',event=>{if(!event.isTrusted||open.disabled)return;ipcRenderer.invoke('detached-terminal:choose').catch(error=>terminalEvent({type:'start-failed',sessionId:document.getElementById('workspace-pty-start')?.dataset.sessionId||'',message:String(error?.message||error).slice(0,500)}));});
 const start=document.getElementById('workspace-pty-start'),stop=document.getElementById('workspace-pty-stop'),screens=document.getElementById('workspace-pty-screens');
 if(!start||!stop||!screens)return;
 start.addEventListener('click',event=>{
  if(!event.isTrusted||start.disabled||terminalBinding||terminalStarting||!terminalListeners.size)return;
  const sessionId=start.dataset.sessionId;if(!sessionId)return;
  terminalStarting=true;const pending={invalidated:false};terminalPending=pending;
  ipcRenderer.invoke('workspace:terminal-start',{sessionId}).then(result=>{
   if(typeof result?.terminalId!=='string'||!result.terminalId)throw new Error('终端标识无效');
   const binding={sessionId,terminalId:result.terminalId,active:true,stopping:false,inputEnabled:false,invalidated:pending.invalidated||start.dataset.sessionId!==sessionId,target:null};terminalBinding=binding;
   terminalEvent({type:'started',sessionId,terminalId:binding.terminalId});
   if(binding.invalidated)terminalEvent({type:'input-disabled',sessionId,terminalId:binding.terminalId});
   queueMicrotask(()=>{if(terminalBinding!==binding||!binding.active)return;binding.target=screens.querySelector('.workspace-pty-screen:not([hidden]) .xterm-helper-textarea');if(!binding.target){binding.inputEnabled=false;binding.stopping=true;terminalEvent({type:'stopping',sessionId,terminalId:binding.terminalId});ipcRenderer.invoke('workspace:terminal-ready',{sessionId,terminalId:binding.terminalId}).catch(error=>terminalEvent({type:'error',sessionId,terminalId:binding.terminalId,message:'终端启动确认失败：'+String(error?.message||error).slice(0,400)}));ipcRenderer.invoke('workspace:terminal-stop',{sessionId,terminalId:binding.terminalId}).catch(error=>{if(terminalBinding===binding){binding.stopping=false;terminalEvent({type:'stop-failed',sessionId,terminalId:binding.terminalId,message:'终端输入组件不可用，停止未确认，可重试：'+String(error?.message||error).slice(0,400)});}});return;}
    ipcRenderer.invoke('workspace:terminal-ready',{sessionId,terminalId:binding.terminalId}).then(()=>{if(terminalBinding===binding&&binding.active&&!binding.stopping&&!binding.invalidated&&start.dataset.sessionId===sessionId)binding.inputEnabled=true;}).catch(error=>{if(terminalBinding===binding&&binding.active)terminalEvent({type:'error',sessionId,terminalId:binding.terminalId,message:'终端启动确认失败，请停止后重试：'+String(error?.message||error).slice(0,400)});});
   });
  }).catch(error=>terminalEvent({type:'start-failed',sessionId,message:String(error?.message||error).slice(0,500)})).finally(()=>{terminalStarting=false;if(terminalPending===pending)terminalPending=null;});
 });
 stop.addEventListener('click',event=>{
  const binding=terminalBinding;if(!event.isTrusted||stop.disabled||!binding||!binding.active||binding.stopping)return;
  binding.stopping=true;binding.inputEnabled=false;terminalEvent({type:'stopping',sessionId:binding.sessionId,terminalId:binding.terminalId});
  ipcRenderer.invoke('workspace:terminal-stop',{sessionId:binding.sessionId,terminalId:binding.terminalId}).catch(error=>{if(terminalBinding===binding){binding.stopping=false;terminalEvent({type:'stop-failed',sessionId:binding.sessionId,terminalId:binding.terminalId,message:'停止未确认，可重试：'+String(error?.message||error).slice(0,450)});}});
 });
 document.addEventListener('keydown',event=>{const binding=terminalBinding;if(!event.isTrusted||!binding?.active||!binding.inputEnabled||!binding.target||event.target!==binding.target||!screens.contains(binding.target))return;binding.lastComposition=null;if(event.ctrlKey&&event.shiftKey&&!event.altKey&&!event.metaKey&&event.key.toLowerCase()==='c'){event.preventDefault();event.stopImmediatePropagation();terminalEvent({type:'copy-selection',sessionId:binding.sessionId,terminalId:binding.terminalId});return;}const value=terminalKey(event);if(value!==null){event.preventDefault();event.stopImmediatePropagation();terminalWrite(binding,value);}},true);
 document.addEventListener('beforeinput',event=>{const binding=terminalBinding;if(!event.isTrusted||!binding?.active||!binding.inputEnabled||!binding.target||event.target!==binding.target||!screens.contains(binding.target)||event.inputType!=='insertText'||event.isComposing||binding.composing||typeof event.data!=='string'||!event.data)return;event.preventDefault();event.stopImmediatePropagation();const last=binding.lastComposition;binding.lastComposition=null;if(last&&last.data===event.data&&event.timeStamp>=last.timeStamp&&event.timeStamp-last.timeStamp<50)return;terminalWrite(binding,event.data);},true);
 document.addEventListener('paste',event=>{const binding=terminalBinding;if(!event.isTrusted||!binding?.active||!binding.inputEnabled||!binding.target||event.target!==binding.target||!screens.contains(binding.target))return;const value=event.clipboardData?.getData('text/plain');if(typeof value==='string'&&value){event.preventDefault();event.stopImmediatePropagation();const normalized=value.length>131072?'':value.replace(/\r?\n/g,'\r');if(value.length>131072||normalized.length>65536||new TextEncoder().encode(normalized).byteLength>65536){terminalEvent({type:'error',sessionId:binding.sessionId,terminalId:binding.terminalId,message:'粘贴内容超过 64 KiB，请分段粘贴。'});return;}ipcRenderer.invoke('workspace:terminal-paste',{sessionId:binding.sessionId,terminalId:binding.terminalId,data:normalized}).catch(error=>terminalEvent({type:'error',sessionId:binding.sessionId,terminalId:binding.terminalId,message:String(error?.message||'终端粘贴失败').slice(0,500)}));}},true);
 document.addEventListener('compositionstart',event=>{const binding=terminalBinding;if(event.isTrusted&&binding?.active&&binding.inputEnabled&&binding.target&&event.target===binding.target&&screens.contains(binding.target)){binding.composing=true;binding.lastComposition=null;}},true);
 document.addEventListener('compositionend',event=>{const binding=terminalBinding;if(!event.isTrusted||!binding?.active||!binding.inputEnabled||!binding.target||event.target!==binding.target||!screens.contains(binding.target))return;binding.composing=false;if(typeof event.data==='string'&&event.data){binding.lastComposition={data:event.data,timeStamp:event.timeStamp};terminalWrite(binding,event.data);}},true);
});
// Only the real, fixed command-panel button can initiate a run. Renderer
// scripts cannot invoke the command-start IPC through the exposed bridge.
window.addEventListener('DOMContentLoaded',()=>{
 const button=document.getElementById('workspace-command-run'),input=document.getElementById('workspace-command-input'),timeout=document.getElementById('workspace-command-timeout');
 if(!button||!input||!timeout)return;
 button.addEventListener('click',event=>{
  if(!event.isTrusted||button.disabled||!commandListeners.size)return;
  const sessionId=button.dataset.sessionId,command=input.value,timeoutMs=Number(timeout.value);
  if(!sessionId){commandEvent({type:'input-error',message:'请先选择会话'});return;}
  if(typeof command!=='string'||!command.trim()){commandEvent({type:'input-error',message:'请输入命令'});return;}
  if(!['0','300000','1800000','7200000'].includes(timeout.value)){commandEvent({type:'input-error',message:'命令超时设置无效'});return;}
  const requestId=crypto.randomUUID();commandEvent({type:'starting',requestId,sessionId,timeoutMs});
  ipcRenderer.invoke('workspace:command-start',{command,sessionId,requestId,timeoutMs}).then(
   result=>commandEvent({type:'started',requestId,sessionId,cwd:result.cwd,timeoutMs:result.timeoutMs}),
   error=>commandEvent({type:'start-failed',requestId,sessionId,message:String(error?.message||error)})
  );
 });
});
contextBridge.exposeInMainWorld('localAI',{
  structuredA2uiEnabled:true,
  listSessions:()=>ipcRenderer.invoke('sessions:list'),
  createSession:()=>ipcRenderer.invoke('sessions:create'),
  bindA2aSession:(input)=>ipcRenderer.invoke('sessions:bind-a2a',input),
  deleteSession:(id)=>ipcRenderer.invoke('sessions:delete',id),
  getSession:(id)=>ipcRenderer.invoke('sessions:get',id),
  discardPrestartDraft:(id,draftId)=>ipcRenderer.invoke('sessions:discard-prestart-draft',id,draftId),
  clearCleanupWarnings:(id,version)=>ipcRenderer.invoke('sessions:clear-cleanup-warnings',id,version),
  chooseHarnessSample:()=>ipcRenderer.invoke('harness:choose'),
  runHarness:(options)=>ipcRenderer.invoke('harness:run',options),
  listTasks:()=>ipcRenderer.invoke('tasks:list'),
  createTask:(data)=>ipcRenderer.invoke('tasks:create',data),
  chooseTaskDirectory:()=>ipcRenderer.invoke('tasks:choose-directory'),
  finishTask:(id)=>ipcRenderer.invoke('tasks:finish',id),
  reviewTask:(id,note)=>ipcRenderer.invoke('tasks:review',{id,note}),
  taskTrace:(id)=>ipcRenderer.invoke('tasks:trace',id),
  retryAer:()=>ipcRenderer.invoke('tasks:retry-aer'),
  recoverTasks:()=>ipcRenderer.invoke('tasks:recover'),
  retryTask:(id)=>ipcRenderer.invoke('tasks:retry',id),
  cancelTask:(id)=>ipcRenderer.invoke('tasks:cancel',id),
  preparePrestartDraft:(payload)=>ipcRenderer.invoke('sessions:prepare-prestart-draft',payload),
  releasePreparedDraft:(payload)=>ipcRenderer.invoke('sessions:release-prepared-draft',payload),
  sendMessage:(payload)=>ipcRenderer.invoke('agent:send',payload),
  cancel:(id)=>ipcRenderer.invoke('agent:cancel',id),
  getSettings:()=>ipcRenderer.invoke('settings:get'),
  diagnoseCodex:()=>ipcRenderer.invoke('settings:diagnose-codex'),
  saveSettings:(settings)=>ipcRenderer.invoke('settings:save',settings),
  getCloudTeam:()=>ipcRenderer.invoke('cloud-team:get'),
  saveCloudTeam:(config)=>ipcRenderer.invoke('cloud-team:save',config),
  getCapabilities:()=>ipcRenderer.invoke('capabilities:get'),
  listA2aConnections:()=>ipcRenderer.invoke('a2a-config:list'),
  saveA2aConnection:input=>ipcRenderer.invoke('a2a-config:save',input),
  removeA2aConnection:id=>ipcRenderer.invoke('a2a-config:remove',id),
  saveCapabilities:(config)=>ipcRenderer.invoke('capabilities:save',config),
  getCapabilitiesDraft:()=>ipcRenderer.invoke('capabilities:draft-get'),
  saveCapabilitiesDraft:(data)=>ipcRenderer.invoke('capabilities:draft-save',data),
  chooseSkill:()=>ipcRenderer.invoke('capabilities:choose-skill'),
  chooseMcpExecutable:()=>ipcRenderer.invoke('capabilities:choose-mcp'),
  chooseWorkspace:()=>ipcRenderer.invoke('workspace:choose'),
  listWorkspace:(path,sessionId)=>ipcRenderer.invoke('workspace:list',{path,sessionId}),
  listWorkspacePage:(path,sessionId,page)=>ipcRenderer.invoke('workspace:list',{path,sessionId,page}),
  readWorkspaceFile:(path,sessionId)=>ipcRenderer.invoke('workspace:read',{path,sessionId}),
  createWorkspaceEntry:(parent,name,kind,sessionId)=>ipcRenderer.invoke('workspace:create',{parent,name,kind,sessionId}),
  saveWorkspaceFile:(path,content,revision,sessionId)=>ipcRenderer.invoke('workspace:save',{path,content,revision,sessionId}),
  searchWorkspace:(query,sessionId,requestId,caseSensitive=false)=>ipcRenderer.invoke('workspace:search',{query,sessionId,requestId,caseSensitive}),
  cancelWorkspaceSearch:(requestId)=>ipcRenderer.invoke('workspace:search-cancel',{requestId}),
  cancelWorkspaceCommand:(requestId)=>ipcRenderer.invoke('workspace:command-cancel',{requestId}),
  onWorkspaceCommand:(listener)=>{if(typeof listener!=='function')throw new Error('事件监听器无效');commandListeners.add(listener);return ()=>commandListeners.delete(listener);},
  onTerminalEvent:(listener)=>{if(typeof listener!=='function')throw new Error('事件监听器无效');terminalListeners.add(listener);return()=>terminalListeners.delete(listener);},
  invalidateTerminal:()=>{if(terminalPending)terminalPending.invalidated=true;if(terminalBinding){terminalBinding.invalidated=true;terminalBinding.inputEnabled=false;terminalEvent({type:'input-disabled',sessionId:terminalBinding.sessionId,terminalId:terminalBinding.terminalId});}},
  resizeTerminal:({sessionId,terminalId,cols,rows})=>{const binding=terminalBinding;if(!binding||!binding.active||binding.sessionId!==sessionId||binding.terminalId!==terminalId||!Number.isInteger(cols)||!Number.isInteger(rows)||cols<1||rows<1||cols>500||rows>300)return Promise.reject(new Error('终端尺寸请求无效'));return ipcRenderer.invoke('workspace:terminal-resize',{sessionId,terminalId,cols,rows});},
  chooseFiles:()=>ipcRenderer.invoke('files:choose'),
  listModels:()=>ipcRenderer.invoke('models:list'),
  delegateCloud:(request)=>ipcRenderer.invoke('cloud:delegate',request),
  onEvent:(callback)=>{const handler=(_,event)=>callback(event);ipcRenderer.on('agent:event',handler);return()=>ipcRenderer.removeListener('agent:event',handler);}
});
