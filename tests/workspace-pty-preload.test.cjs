'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function fixture({failFirstStop=false,failReady=false,deferReady=false,deferStart=false,noTarget=false}={}){
 const ipcHandlers={},documentHandlers={},calls=[],listeners={ready:[]};let api,resolveReady,resolveStart;
 const target={},screens={contains:x=>x===target,querySelector:()=>noTarget?null:target};
 const button=()=>({disabled:false,dataset:{sessionId:'s1'},addEventListener:(type,fn)=>{listeners[type]=fn;}});
 const start=button(),stop={disabled:false,addEventListener:(type,fn)=>{listeners.stop=fn;}};
 const elements={'workspace-pty-start':start,'workspace-pty-stop':stop,'workspace-pty-screens':screens};
 const document={getElementById:id=>elements[id]||null,addEventListener:(name,fn)=>{documentHandlers[name]=fn;}};
 const ipcRenderer={on:(name,fn)=>{ipcHandlers[name]=fn;},invoke:(name,payload)=>{calls.push({name,payload});if(name==='workspace:terminal-stop'&&failFirstStop){failFirstStop=false;return Promise.reject(new Error('failure'));}if(name==='workspace:terminal-ready'&&failReady)return Promise.reject(new Error('ready failure'));if(name==='workspace:terminal-ready'&&deferReady)return new Promise(resolve=>{resolveReady=resolve;});if(name==='workspace:terminal-start'&&deferStart)return new Promise(resolve=>{resolveStart=resolve;});return Promise.resolve(name==='workspace:terminal-start'?{terminalId:'t1'}:true);}};
 const window={addEventListener:(name,fn)=>{if(name==='DOMContentLoaded')listeners.ready.push(fn);}};
 const sandbox={require:name=>{assert.equal(name,'electron');return {ipcRenderer,contextBridge:{exposeInMainWorld:(_,v)=>{api=v;}}};},window,document,crypto:{randomUUID:()=> 'uuid'},queueMicrotask,Promise,Set,Number,String,Error,TextEncoder};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.cjs'),'utf8'),sandbox);
 for(const fn of listeners.ready)fn();
 return {api,calls,listeners,documentHandlers,target,start,stop,ipcHandlers,resolveReady:()=>resolveReady(true),resolveStart:()=>resolveStart({terminalId:'t1'})};
}
const event=(target,extra={})=>({isTrusted:true,target,preventDefault(){},stopImmediatePropagation(){},...extra});
test('composition reaches xterm, oversized commits report errors, and AltGraph sends a printable character once',async()=>{
 const f=fixture(),events=[];f.api.onTerminalEvent(e=>events.push(e));f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 f.documentHandlers.compositionstart(event(f.target));f.documentHandlers.beforeinput(event(f.target,{inputType:'insertText',data:'中文',isComposing:false,timeStamp:99}));
 let stopped=false,prevented=false;f.documentHandlers.compositionend(event(f.target,{data:'中文',timeStamp:100,preventDefault(){prevented=true;},stopImmediatePropagation(){stopped=true;}}));
 assert.equal(stopped,false);assert.equal(prevented,false);f.documentHandlers.beforeinput(event(f.target,{inputType:'insertText',data:'中文',isComposing:false,timeStamp:101}));
 f.documentHandlers.compositionend(event(f.target,{data:'x'.repeat(65537),timeStamp:200}));assert.match(events.at(-1).message,/分段输入/);
 let altPrevented=false;f.documentHandlers.keydown(event(f.target,{key:'@',ctrlKey:true,altKey:true,getModifierState:k=>k==='AltGraph',preventDefault(){altPrevented=true;}}));assert.equal(altPrevented,true);
 f.documentHandlers.keydown(event(f.target,{key:'Dead',ctrlKey:true,altKey:true,getModifierState:()=>true}));f.documentHandlers.keydown(event(f.target,{isTrusted:false,key:'@',ctrlKey:true,altKey:true,getModifierState:()=>true}));
 assert.deepEqual(f.calls.filter(x=>x.name==='workspace:terminal-write').map(x=>x.payload.data),['中文','@']);
});
test('paste normalizes line endings and all input limits use UTF-8 bytes',async()=>{
 const f=fixture(),events=[];f.api.onTerminalEvent(e=>events.push(e));f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 const paste=value=>f.documentHandlers.paste(event(f.target,{clipboardData:{getData:()=>value}}));
 paste('a\r\nb\nc\rd');paste('😀'.repeat(16384));paste('汉'.repeat(21846));assert.match(events.at(-1).message,/64 KiB/);
 f.documentHandlers.beforeinput(event(f.target,{inputType:'insertText',data:'😀'.repeat(16385),isComposing:false,timeStamp:200}));assert.match(events.at(-1).message,/64 KiB/);
 f.documentHandlers.compositionend(event(f.target,{data:'汉'.repeat(21846),timeStamp:300}));assert.match(events.at(-1).message,/64 KiB/);
 assert.deepEqual(f.calls.filter(x=>x.name==='workspace:terminal-paste').map(x=>x.payload.data),['a\rb\rc\rd','😀'.repeat(16384)]);
});
test('terminal accepts only trusted input from its bound element and remains stoppable after invalidation',async()=>{
 const f=fixture(),events=[];f.api.onTerminalEvent(e=>events.push(e));
 f.listeners.click({isTrusted:false});assert.equal(f.calls.length,0);
 f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(events[0].type,'started');
 f.documentHandlers.keydown(event({}, {key:'x'}));f.documentHandlers.keydown(event(f.target,{isTrusted:false,key:'x'}));
 f.documentHandlers.keydown(event(f.target,{key:'c',ctrlKey:true}));
 f.documentHandlers.keydown(event(f.target,{key:'ArrowUp'}));
 f.documentHandlers.keydown(event(f.target,{key:'😀'}));
 f.documentHandlers.paste(event(f.target,{clipboardData:{getData:()=> 'hello'}}));
 f.documentHandlers.compositionend(event(f.target,{data:'中文',timeStamp:100}));
 f.documentHandlers.beforeinput(event(f.target,{inputType:'insertText',data:'中文',isComposing:false,timeStamp:101}));
 f.documentHandlers.beforeinput(event(f.target,{isTrusted:false,inputType:'insertText',data:'forged'}));
 f.documentHandlers.beforeinput(event(f.target,{inputType:'insertText',data:'inserted',isComposing:false,timeStamp:200}));
 assert.deepEqual(f.calls.filter(x=>['workspace:terminal-write','workspace:terminal-paste'].includes(x.name)).map(x=>x.payload.data),['\x03','\x1b[A','😀','hello','中文','inserted']);
 let prevented=false;f.documentHandlers.paste(event(f.target,{clipboardData:{getData:()=> 'x'.repeat(65537)},preventDefault(){prevented=true;}}));assert.equal(prevented,true);assert.match(events.at(-1).message,/分段粘贴/);
 f.api.invalidateTerminal();assert.equal(events.at(-1).type,'input-disabled');assert.equal(events.at(-1).sessionId,'s1');f.documentHandlers.keydown(event(f.target,{key:'x'}));assert.equal(f.calls.filter(x=>['workspace:terminal-write','workspace:terminal-paste'].includes(x.name)).length,6);
 f.listeners.stop({isTrusted:true});assert.equal(f.calls.at(-1).name,'workspace:terminal-stop');assert.equal(f.calls.at(-1).payload.terminalId,'t1');
});
test('ready failure disables input and permits trusted stop',async()=>{
 const f=fixture({failReady:true}),events=[];f.api.onTerminalEvent(e=>events.push(e));f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 assert.match(events.at(-1).message,/启动确认失败/);f.documentHandlers.keydown(event(f.target,{key:'a'}));assert.equal(f.calls.filter(x=>x.name==='workspace:terminal-write').length,0);
 f.listeners.stop({isTrusted:true});assert.equal(f.calls.at(-1).name,'workspace:terminal-stop');
});
test('session invalidation while ready is pending cannot re-enable input',async()=>{
 const f=fixture({deferReady:true});f.api.onTerminalEvent(()=>{});f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 f.api.invalidateTerminal();f.resolveReady();await new Promise(resolve=>setImmediate(resolve));f.documentHandlers.keydown(event(f.target,{key:'x'}));
 assert.equal(f.calls.filter(x=>x.name==='workspace:terminal-write').length,0);f.listeners.stop({isTrusted:true});assert.equal(f.calls.at(-1).name,'workspace:terminal-stop');
});
test('session invalidation while start is pending remains effective after switching back',async()=>{
 const f=fixture({deferStart:true}),events=[];f.api.onTerminalEvent(e=>events.push(e));f.listeners.click({isTrusted:true});f.api.invalidateTerminal();f.resolveStart();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(events.some(e=>e.type==='input-disabled'&&e.sessionId==='s1'),true);
 f.documentHandlers.keydown(event(f.target,{key:'x'}));assert.equal(f.calls.filter(x=>x.name==='workspace:terminal-write').length,0);f.listeners.stop({isTrusted:true});assert.equal(f.calls.at(-1).name,'workspace:terminal-stop');
});
test('failed stop retains binding and permits another trusted stop',async()=>{
 const f=fixture({failFirstStop:true}),events=[];f.api.onTerminalEvent(e=>events.push(e));f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 f.listeners.stop({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));assert.match(events.at(-1).message,/可重试/);
 f.listeners.stop({isTrusted:true});assert.equal(f.calls.filter(x=>x.name==='workspace:terminal-stop').length,2);
});
test('missing input component requests ready before stop and permits stop retry',async()=>{
 const f=fixture({noTarget:true,failFirstStop:true}),events=[];f.api.onTerminalEvent(e=>events.push(e));f.listeners.click({isTrusted:true});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.calls.map(x=>x.name),['workspace:terminal-start','workspace:terminal-ready','workspace:terminal-stop']);assert.equal(events.at(-1).type,'stop-failed');
 f.listeners.stop({isTrusted:true});assert.equal(f.calls.filter(x=>x.name==='workspace:terminal-stop').length,2);
});
