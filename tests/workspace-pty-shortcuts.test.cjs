'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

test('trusted terminal copy shortcut never sends interrupt; Ctrl+C and function keys reach PTY',async()=>{
 const windowEvents={},docEvents={},writes=[],events=[];let api;
 const target={},screens={querySelector:()=>target,contains:t=>t===target};
 const start={disabled:false,dataset:{sessionId:'session'},addEventListener:(name,fn)=>start[name]=fn},stop={addEventListener(){}};
 const elements={'workspace-pty-start':start,'workspace-pty-stop':stop,'workspace-pty-screens':screens};
 const document={getElementById:id=>elements[id],addEventListener:(name,fn)=>docEvents[name]=fn};
 const ipc={on(){},invoke:(name,payload)=>{if(name==='workspace:terminal-write')writes.push(payload.data);return Promise.resolve(name==='workspace:terminal-start'?{terminalId:'id'}:undefined);}};
 vm.runInNewContext(fs.readFileSync('src/preload.cjs','utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_,a)=>api=a},ipcRenderer:ipc}),window:{addEventListener:(name,fn)=>(windowEvents[name]??=[]).push(fn)},document,queueMicrotask,Promise,console,TextEncoder});
 api.onTerminalEvent(e=>events.push(e));for(const fn of windowEvents.DOMContentLoaded)fn();start.click({isTrusted:true});await new Promise(r=>setTimeout(r,0));
 const key=(name,opts={})=>{let prevented=false;docEvents.keydown({key:name,target,isTrusted:true,ctrlKey:false,shiftKey:false,altKey:false,metaKey:false,isComposing:false,preventDefault(){prevented=true;},stopImmediatePropagation(){},...opts});return prevented;};
 assert.equal(key('C',{ctrlKey:true,shiftKey:true}),true);assert.deepEqual(writes,[]);assert.equal(events.at(-1).type,'copy-selection');
 key('c',{ctrlKey:true});assert.equal(writes.at(-1),'\x03');
 const expected=['\x1bOP','\x1bOQ','\x1bOR','\x1bOS','\x1b[15~','\x1b[17~','\x1b[18~','\x1b[19~','\x1b[20~','\x1b[21~','\x1b[23~','\x1b[24~'];
 for(let i=0;i<12;i++)key('F'+(i+1));assert.deepEqual(writes.slice(1),expected);
 key('C',{ctrlKey:true,shiftKey:true,isTrusted:false});assert.equal(events.filter(e=>e.type==='copy-selection').length,1);
 const before=writes.length;
 key('ArrowLeft',{ctrlKey:true});key('ArrowRight',{ctrlKey:true});key('ArrowUp',{shiftKey:true});key('Tab',{shiftKey:true});
 key('Home',{ctrlKey:true,shiftKey:true});key('Delete',{altKey:true});key('ArrowDown');
 assert.deepEqual(writes.slice(before),['\x1b[1;5D','\x1b[1;5C','\x1b[1;2A','\x1b[Z','\x1b[1;6H','\x1b[3;3~','\x1b[B']);
 key('ArrowLeft',{ctrlKey:true,isTrusted:false});key('F1',{ctrlKey:true});
 assert.equal(writes.length,before+7);
});

test('copy event writes only selected text and skips empty selection',async()=>{
 let handler,selection='selected text';const copied=[];
 const host={hidden:false,isConnected:true,remove(){}},els={'workspace-pty-start':{dataset:{}},'workspace-pty-stop':{dataset:{}},'workspace-pty-status':{},'workspace-pty-screens':{append(){},},'workspace-pty-clear':{addEventListener(){}}};
 class Terminal {constructor(){this.parser={registerOscHandler(){}};}loadAddon(){}open(){}getSelection(){return selection;}write(){} }
 const window={Terminal,FitAddon:{FitAddon:class{}},localAI:{onTerminalEvent(fn){handler=fn;}}};
 const document={getElementById:id=>els[id],createElement:()=>host};
 vm.runInNewContext(fs.readFileSync('renderer/workspace-pty.js','utf8'),{window,document,navigator:{clipboard:{writeText:async text=>copied.push(text)}},requestAnimationFrame(){},Promise,console});
 window.workspacePty.init({getSession:()=> 's'});handler({type:'started',sessionId:'s',terminalId:'t'});handler({type:'copy-selection',sessionId:'s',terminalId:'t'});selection='';handler({type:'copy-selection',sessionId:'s',terminalId:'t'});await Promise.resolve();assert.deepEqual(copied,['selected text']);
});
