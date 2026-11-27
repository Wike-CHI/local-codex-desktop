'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {registerDetachedTerminals}=require('../src/detached-terminal.cjs');
test('detached terminal uses main-owned session and rejects other senders',async()=>{
 const handlers=new Map(),events=[],writes=[],stops=[],windows=[];let menu,active;
 const ipcMain={handle:(name,fn)=>handlers.set(name,fn)};
 class FakeWindow extends EventEmitter {constructor(options){super();this.title=options.title;this.webContents=new EventEmitter();Object.assign(this.webContents,{id:windows.length+9,mainFrame:{},setWindowOpenHandler(){},isDestroyed:()=>false,send:(...args)=>events.push(args)});windows.push(this);}isDestroyed(){return false}getTitle(){return this.title}loadFile(){return Promise.resolve()}close(){this.emit('closed')}}
 const main=new EventEmitter();Object.assign(main,{webContents:{id:2,mainFrame:{}},isDestroyed:()=>false});
 const sessions=[{id:'12345678-1234-4234-8234-123456789012',title:'固定会话'}];
 const terminal={start:options=>{active=options;return {id:'terminal-one'}},write:input=>writes.push(input),resize(){},stop:input=>stops.push(input)};
 registerDetachedTerminals({ipcMain,BrowserWindow:FakeWindow,Menu:{buildFromTemplate:t=>{menu=t;return {popup(){}}}},getMain:()=>main,store:{list:()=>sessions,get:id=>sessions.find(s=>s.id===id)},workspacePath:async()=> 'C:\\workspace',terminal,protectProcessTree:async()=>{}});
 const mainEvent={sender:main.webContents,senderFrame:main.webContents.mainFrame};
 handlers.get('detached-terminal:choose')(mainEvent);menu[0].click();
 const w=windows[0],event={sender:w.webContents,senderFrame:w.webContents.mainFrame};
 assert.match(w.title,/12345678-1234-4234-8234-123456789012/);
 await handlers.get('detached-terminal:bootstrap')(event);
 active.emit({type:'data',data:'early'});assert.equal(events.length,0);
 handlers.get('detached-terminal:ready')(event);assert.deepEqual(events[0][1],{type:'data',text:'early'});
 handlers.get('detached-terminal:write')(event,{data:'abc',sessionId:'attacker',terminalId:'attacker'});
 assert.deepEqual(writes[0],{owner:{windowId:w.webContents.id,sessionId:sessions[0].id},id:'terminal-one',data:'abc'});
 assert.throws(()=>handlers.get('detached-terminal:write')({sender:main.webContents,senderFrame:main.webContents.mainFrame},{data:'bad'}),/身份/);
 assert.throws(()=>handlers.get('detached-terminal:write')({sender:w.webContents,senderFrame:{}},{data:'bad'}),/身份/);
 w.close();assert.equal(stops[0].id,'terminal-one');assert.throws(()=>handlers.get('detached-terminal:write')(event,{data:'bad'}),/身份/);
});

function cleanupFixture({stop,workspacePath=async()=> 'C:\\workspace',reportCleanup=()=>{},protectProcessTree=async()=>{}}){
 const handlers=new Map(),windows=[],messages=[],main=new EventEmitter();let menu,started=0,active;
 Object.assign(main,{webContents:{id:2,mainFrame:{}},isDestroyed:()=>false});
 class FakeWindow extends EventEmitter{constructor(){super();this.destroyed=false;this.webContents=new EventEmitter();Object.assign(this.webContents,{id:windows.length+10,mainFrame:{},setWindowOpenHandler(){},isDestroyed:()=>this.destroyed,send:(...args)=>messages.push(args)});windows.push(this);}isDestroyed(){return this.destroyed}getTitle(){return 'fixture'}loadFile(){return Promise.resolve()}close(){this.destroyed=true;this.emit('closed')}}
 const session={id:'12345678-1234-4234-8234-123456789012',title:'test'};
 registerDetachedTerminals({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},BrowserWindow:FakeWindow,Menu:{buildFromTemplate:t=>{menu=t;return {popup(){}}}},getMain:()=>main,store:{list:()=>[session],get:()=>session},workspacePath,terminal:{start:o=>{started++;active=o;return{id:'one'}},stop,write(){},resize(){}},protectProcessTree,reportCleanup,retryDelayMs:2,stopTimeoutMs:20});
 const mainEvent={sender:main.webContents,senderFrame:main.webContents.mainFrame};handlers.get('detached-terminal:choose')(mainEvent);menu[0].click();
 const w=windows[0],event={sender:w.webContents,senderFrame:w.webContents.mainFrame};
 return {handlers,mainEvent,w,event,windows,messages,menu:()=>menu,started:()=>started,active:()=>active};
}

test('stop failures retry then report and retain cleanup state until actual exit',async()=>{
 let attempts=0;const reports=[];
 const f=cleanupFixture({stop:()=>{attempts++;throw Error('offline')},reportCleanup:x=>reports.push(x)});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);f.w.close();
 await new Promise(resolve=>setTimeout(resolve,35));
 assert.equal(attempts,3);assert.equal(reports.length,1);assert.match(reports[0],/可能仍在运行/);
 assert.throws(()=>f.handlers.get('detached-terminal:choose')(f.mainEvent),/停止失败/);
 f.active().emit({type:'exit',exitCode:0});
 assert.equal(f.handlers.get('detached-terminal:choose')(f.mainEvent),true);
});

test('stop retry can recover, and close during startup never creates a process',async()=>{
 let attempts=0;const reports=[];
 const f=cleanupFixture({stop:()=>{if(++attempts===1)throw Error('temporary')},reportCleanup:x=>reports.push(x)});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);f.w.close();
 await new Promise(resolve=>setTimeout(resolve,8));assert.equal(attempts,2);f.active().emit({type:'exit',exitCode:0});
 await new Promise(resolve=>setTimeout(resolve,25));assert.deepEqual(reports,[]);
 let resolvePath;const g=cleanupFixture({stop:()=>{throw Error('unexpected')},workspacePath:()=>new Promise(resolve=>{resolvePath=resolve})});
 const pending=g.handlers.get('detached-terminal:bootstrap')(g.event);g.w.close();resolvePath('C:\\workspace');
 await assert.rejects(pending,/已关闭/);assert.equal(g.started(),0);
});

test('stop accepted without exit reports timeout instead of claiming cleanup',async()=>{
 const reports=[];const f=cleanupFixture({stop:()=>true,reportCleanup:x=>reports.push(x)});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);f.w.close();
 await new Promise(resolve=>setTimeout(resolve,35));assert.equal(reports.length,1);
 assert.throws(()=>f.handlers.get('detached-terminal:choose')(f.mainEvent),/停止失败/);
 f.active().emit({type:'exit'});assert.equal(f.handlers.get('detached-terminal:choose')(f.mainEvent),true);
});

test('stale menus and already-created windows cannot bypass cleanup failure',async()=>{
 const reports=[];const f=cleanupFixture({stop:()=>{throw Error('offline')},reportCleanup:x=>reports.push(x)});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);
 f.handlers.get('detached-terminal:choose')(f.mainEvent);const staleClick=f.menu()[0].click;
 staleClick();const other=f.windows[1],otherEvent={sender:other.webContents,senderFrame:other.webContents.mainFrame};
 f.w.close();await new Promise(resolve=>setTimeout(resolve,20));
 staleClick();assert.equal(f.windows.length,2);
 await assert.rejects(f.handlers.get('detached-terminal:bootstrap')(otherEvent),/停止失败/);
 assert.equal(f.started(),1);f.active().emit({type:'exit'});
});

test('cleanup failure during asynchronous bootstrap prevents another terminal start',async()=>{
 let releasePath,paths=0;const f=cleanupFixture({stop:()=>{throw Error('offline')},workspacePath:()=>++paths===1?Promise.resolve('C:\\workspace'):new Promise(resolve=>{releasePath=resolve})});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);
 f.handlers.get('detached-terminal:choose')(f.mainEvent);f.menu()[0].click();
 const other=f.windows[1],otherEvent={sender:other.webContents,senderFrame:other.webContents.mainFrame};
 const pending=f.handlers.get('detached-terminal:bootstrap')(otherEvent);f.w.close();
 await new Promise(resolve=>setTimeout(resolve,20));releasePath('C:\\workspace');
 await assert.rejects(pending,/停止失败/);assert.equal(f.started(),1);f.active().emit({type:'exit'});
});

test('cleanup failure during process protection is checked before start', {skip:process.platform!=='win32'},async()=>{
 let releaseProtection,protectCalls=0;
 const f=cleanupFixture({stop:()=>{throw Error('offline')},protectProcessTree:()=>++protectCalls===1?Promise.resolve():new Promise(resolve=>{releaseProtection=resolve})});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);
 f.handlers.get('detached-terminal:choose')(f.mainEvent);f.menu()[0].click();
 const other=f.windows[1],otherEvent={sender:other.webContents,senderFrame:other.webContents.mainFrame};
 const pending=f.handlers.get('detached-terminal:bootstrap')(otherEvent);
 await new Promise(resolve=>setImmediate(resolve));f.w.close();await new Promise(resolve=>setTimeout(resolve,20));releaseProtection();
 await assert.rejects(pending,/停止失败/);assert.equal(f.started(),1);f.active().emit({type:'exit'});
});

test('startup output overflow uses the same bounded stop failure handling',async()=>{
 let attempts=0;const reports=[];const f=cleanupFixture({stop:()=>{attempts++;throw Error('offline')},reportCleanup:x=>reports.push(x)});
 await f.handlers.get('detached-terminal:bootstrap')(f.event);
 f.active().emit({type:'data',data:'x'.repeat(1024*1024+1)});
 assert.match(f.messages[0][1].message,/退出尚未确认/);assert.doesNotMatch(f.messages[0][1].message,/已停止/);
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(attempts,3);assert.equal(reports.length,1);
 assert.throws(()=>f.handlers.get('detached-terminal:choose')(f.mainEvent),/停止失败/);
 f.active().emit({type:'exit'});assert.deepEqual(f.messages.at(-1)[1],{type:'exit'});assert.equal(f.handlers.get('detached-terminal:choose')(f.mainEvent),true);
});

test('overflow exit does not send to a destroyed window',async()=>{
 const f=cleanupFixture({stop:()=>true});await f.handlers.get('detached-terminal:bootstrap')(f.event);
 f.active().emit({type:'data',data:'x'.repeat(1024*1024+1)});assert.equal(f.messages.length,1);
 f.w.close();f.active().emit({type:'exit'});assert.equal(f.messages.length,1);
});
