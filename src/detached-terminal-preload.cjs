'use strict';
const {contextBridge,ipcRenderer}=require('electron');
const listeners=new Set();let active=false,ended=false,target=null,lastComposition=null,composing=false;
function emit(event){for(const listener of listeners)try{listener(event);}catch{}}
ipcRenderer.on('detached-terminal:event',(_event,event)=>{if(!event||typeof event!=='object')return;if(event.type==='exit'){ended=true;active=false;}emit(event);});
function write(data,kind='输入'){if(!active||typeof data!=='string'||!data)return;if(data.length>65536||new TextEncoder().encode(data).byteLength>65536){emit({type:'error',message:`${kind}内容超过 64 KiB，请分段${kind}`});return;}ipcRenderer.invoke('detached-terminal:write',{data}).catch(()=>emit({type:'error',message:'终端输入失败'}));}
function key(event){
 if(event.isComposing||event.key==='Process'||event.key==='Dead'||event.metaKey)return null;
 if(event.getModifierState?.('AltGraph')&&Array.from(event.key).length===1)return event.key;
 const keys={Enter:'\r',Backspace:'\x7f',Tab:'\t',Escape:'\x1b',ArrowUp:'\x1b[A',ArrowDown:'\x1b[B',ArrowRight:'\x1b[C',ArrowLeft:'\x1b[D',Home:'\x1b[H',End:'\x1b[F',Insert:'\x1b[2~',Delete:'\x1b[3~',PageUp:'\x1b[5~',PageDown:'\x1b[6~',F1:'\x1bOP',F2:'\x1bOQ',F3:'\x1bOR',F4:'\x1bOS',F5:'\x1b[15~',F6:'\x1b[17~',F7:'\x1b[18~',F8:'\x1b[19~',F9:'\x1b[20~',F10:'\x1b[21~',F11:'\x1b[23~',F12:'\x1b[24~'};
 const modifier=1+(event.shiftKey?1:0)+(event.altKey?2:0)+(event.ctrlKey?4:0),navigation={ArrowUp:'A',ArrowDown:'B',ArrowRight:'C',ArrowLeft:'D',Home:'H',End:'F'},tilde={Insert:2,Delete:3,PageUp:5,PageDown:6};
 if(modifier>1&&Object.hasOwn(navigation,event.key))return `\x1b[1;${modifier}${navigation[event.key]}`;
 if(modifier>1&&Object.hasOwn(tilde,event.key))return `\x1b[${tilde[event.key]};${modifier}~`;
 if(event.key==='Tab'&&event.shiftKey&&!event.ctrlKey&&!event.altKey)return '\x1b[Z';
 if(/^F(?:[1-9]|1[0-2])$/.test(event.key)&&(event.shiftKey||event.altKey||event.ctrlKey))return null;
 if(event.ctrlKey){if(!event.altKey&&event.key.toLowerCase()==='v')return null;if(!event.altKey&&/^[a-z]$/i.test(event.key))return String.fromCharCode(event.key.toUpperCase().charCodeAt(0)-64);return null;}
 const value=keys[event.key]||(Array.from(event.key).length===1?event.key:null);return value&&event.altKey?'\x1b'+value:value;
}
function owns(event){return event.isTrusted&&active&&target&&target.isConnected&&event.target===target&&document.getElementById('terminal')?.contains(target);}
document.addEventListener('keydown',event=>{if(!owns(event))return;lastComposition=null;if(event.ctrlKey&&event.shiftKey&&!event.altKey&&!event.metaKey&&event.key.toLowerCase()==='c'){event.preventDefault();event.stopImmediatePropagation();emit({type:'copy-selection'});return;}const value=key(event);if(value!==null){event.preventDefault();event.stopImmediatePropagation();write(value);}},true);
document.addEventListener('beforeinput',event=>{if(!owns(event)||event.inputType!=='insertText'||event.isComposing||composing||typeof event.data!=='string'||!event.data)return;event.preventDefault();event.stopImmediatePropagation();const last=lastComposition;lastComposition=null;if(last&&last.data===event.data&&event.timeStamp>=last.timeStamp&&event.timeStamp-last.timeStamp<50)return;write(event.data);},true);
document.addEventListener('paste',event=>{if(!owns(event))return;const value=event.clipboardData?.getData('text/plain');if(typeof value!=='string'||!value)return;event.preventDefault();event.stopImmediatePropagation();const normalized=value.length>131072?'':value.replace(/\r?\n/g,'\r');if(value.length>131072||normalized.length>65536||new TextEncoder().encode(normalized).byteLength>65536){emit({type:'error',message:'粘贴内容超过 64 KiB，请分段粘贴'});return;}ipcRenderer.invoke('detached-terminal:paste',{data:normalized}).catch(error=>emit({type:'error',message:String(error?.message||'终端粘贴失败').slice(0,500)}));},true);
document.addEventListener('compositionstart',event=>{if(owns(event)){composing=true;lastComposition=null;}},true);
document.addEventListener('compositionend',event=>{if(!owns(event))return;composing=false;if(typeof event.data!=='string'||!event.data)return;lastComposition={data:event.data,timeStamp:event.timeStamp};write(event.data);},true);
contextBridge.exposeInMainWorld('detachedTerminal',{
 onEvent:listener=>{if(typeof listener!=='function')throw Error('监听器无效');listeners.add(listener);return ()=>listeners.delete(listener);},
 resize:(cols,rows)=>{if(!active)return Promise.reject(Error('终端尚未就绪'));if(!Number.isInteger(cols)||cols<2||cols>500||!Number.isInteger(rows)||rows<2||rows>300)return Promise.reject(Error('终端尺寸无效'));return ipcRenderer.invoke('detached-terminal:resize',{cols,rows});}
});
window.addEventListener('load',async()=>{try{target=document.querySelector('#terminal .xterm-helper-textarea');if(!target||!listeners.size)throw Error('终端输入组件不可用');await ipcRenderer.invoke('detached-terminal:bootstrap');await ipcRenderer.invoke('detached-terminal:ready');if(!ended){active=true;emit({type:'ready'});}}catch(error){active=false;emit({type:'error',message:String(error?.message||'终端启动失败').slice(0,500)});}});
