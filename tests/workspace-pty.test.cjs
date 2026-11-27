'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createWorkspacePty,MAX_INPUT,MAX_OUTPUT,MAX_TERMINALS,MAX_PARSER_ITEMS}=require('../src/workspace-pty.cjs');
function fixture(options={}){
 const instances=[];let time=0;
 const forkImpl=(file,args,options)=>{const child=new EventEmitter();Object.assign(child,{file,args,options,connected:true,messages:[],killed:0,send(msg,cb){this.messages.push(msg);cb?.();},kill(){this.killed++;}});instances.push(child);return child;};
 const service=createWorkspacePty({forkImpl,platform:'win32',env:{SystemRoot:'C:\\Windows',OPENAI_API_KEY:'do-not-forward'},now:()=>time,...options});
 return {service,instances,advance:ms=>time+=ms};
}
const owner={windowId:17,sessionId:'session-1'},other={windowId:18,sessionId:'session-1'};
function start(service,emit=()=>{}){return service.start({owner,cwd:'C:\\test',cols:80,rows:24,emit});}
test('bracketed paste follows parsed PTY mode across split and reset sequences',async()=>{
 const {service,instances}=fixture(),{id}=start(service),child=instances[0];
 for(const c of '\x1b[?2004h')child.emit('message',{type:'data',data:c});
 const pending=service.paste({owner,id,data:'one\r\ntwo\n'}),following=service.write({owner,id,data:'Z'});await pending;await following;assert.deepEqual(child.messages.slice(-2).map(x=>x.data),['\x1b[200~one\rtwo\r\x1b[201~','Z']);
 await assert.rejects(service.paste({owner,id,data:'x'.repeat(MAX_INPUT-11)}),/64 KiB/);
 for(const c of '\x1b]0;?2004l\x07')child.emit('message',{type:'data',data:c});
 await service.paste({owner,id,data:'x'});assert.equal(child.messages.at(-1).data,'\x1b[200~x\x1b[201~');
 for(const c of '\x1b[?2004l')child.emit('message',{type:'data',data:c});
 await service.paste({owner,id,data:'z'});assert.equal(child.messages.at(-1).data,'z');
 for(const c of '\x1b[?2004h\x1bc')child.emit('message',{type:'data',data:c});
 await service.paste({owner,id,data:'q'});assert.equal(child.messages.at(-1).data,'q');
 await assert.rejects(service.paste({owner,id,data:'x'.repeat(MAX_INPUT+1)}),/64 KiB/);
 assert.throws(()=>service.paste({owner:other,id,data:'x'}),/不属于/);
 service.stop({owner,id});child.emit('close',0);
});
test('mode isolation and bounded parser backlog fail closed for paste',async()=>{
 const {service,instances}=fixture(),events=[];const first=start(service,e=>events.push(e)).id,second=start(service).id;
 instances[0].emit('message',{type:'data',data:'\x1b[?2004h'});
 await service.paste({owner,id:first,data:'a'});await service.paste({owner,id:second,data:'b'});
 assert.equal(instances[0].messages.at(-1).data,'\x1b[200~a\x1b[201~');assert.equal(instances[1].messages.at(-1).data,'b');
 for(let i=0;i<66;i++)instances[0].emit('message',{type:'data',data:'x'.repeat(16384)});
 await assert.rejects(service.paste({owner,id:first,data:'a'}),/粘贴已禁用/);assert.ok(events.some(e=>e.type==='error'&&e.message.includes('粘贴已禁用')));
 await service.paste({owner,id:second,data:'c'});assert.equal(instances[1].messages.at(-1).data,'c');
 service.stop({owner,id:first});service.stop({owner,id:second});for(const child of instances)child.emit('close',0);
});
test('blocked parser with excessive zero-byte resize items disables paste without unbounded queueing',async()=>{
 let release,resizeCount=0;const parserFactory=()=>({modes:{bracketedPasteMode:false},write(_data,cb){release=cb;},resize(){resizeCount++;},dispose(){}});
 const {service,instances}=fixture({parserFactory}),events=[],{id}=start(service,e=>events.push(e)),child=instances[0];
 child.emit('message',{type:'data',data:'held'});await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');
 for(let i=0;i<MAX_PARSER_ITEMS+20;i++)service.resize({owner,id,cols:80,rows:24});
 assert.equal(events.filter(e=>e.type==='error'&&e.message.includes('粘贴已禁用')).length,1);
 await assert.rejects(service.paste({owner,id,data:'text'}),/粘贴已禁用/);
 release();await new Promise(resolve=>setImmediate(resolve));assert.equal(resizeCount,0);
 service.stop({owner,id});child.emit('close',0);
});
test('persistent terminal forwards input, resize and events only for the owning session',()=>{
 const {service,instances}=fixture(),events=[];const {id}=start(service,e=>events.push(e));const child=instances[0];
 assert.equal(child.options.env.OPENAI_API_KEY,undefined);assert.equal(child.options.env.ELECTRON_RUN_AS_NODE,'1');
 service.write({owner,id,data:'first\r'});service.write({owner,id,data:'second\r'});service.resize({owner,id,cols:100,rows:30});
 child.emit('message',{type:'data',data:'one'});child.emit('message',{type:'data',data:'two'});
 assert.deepEqual(child.messages.map(x=>x.type),['start','write','write','resize']);assert.deepEqual(events.map(x=>x.data),['one','two']);
 assert.throws(()=>service.write({owner:other,id,data:'x'}),/不属于/);assert.throws(()=>service.resize({owner:{...owner,sessionId:'another'},id,cols:80,rows:24}),/不属于/);
 assert.equal(service.stop({owner,id}),true);assert.equal(child.messages.at(-1).type,'stop');assert.throws(()=>service.write({owner,id,data:'x'}),/停止/);
 child.emit('message',{type:'exit',exitCode:0});child.emit('close',0);assert.equal(events.at(-1).type,'exit');assert.throws(()=>service.stop({owner,id}),/不存在/);
});
test('limits sizes, bounds output rate and signals failure by stopping',()=>{
 const {service,instances,advance}=fixture(),events=[];const {id}=start(service,e=>events.push(e));
 assert.throws(()=>service.write({owner,id,data:'a'.repeat(MAX_INPUT+1)}),/过大/);assert.throws(()=>service.resize({owner,id,cols:0,rows:24}),/尺寸/);
 const child=instances[0];child.emit('message',{type:'data',data:'a'.repeat(16383)+'😀'});assert.equal(events.filter(x=>x.type==='data').map(x=>x.data).join(''),'a'.repeat(16383)+'😀');
 advance(1001);child.emit('message',{type:'data',data:'x'.repeat(MAX_OUTPUT+1)});assert.equal(events.at(-1).type,'error');assert.equal(child.messages.at(-1).type,'stop');child.emit('close',1);
});
test('terminal count and cleanup are scoped to owner',()=>{
 const {service,instances}=fixture();for(let i=0;i<MAX_TERMINALS;i++)start(service);assert.throws(()=>start(service),/上限/);
 assert.deepEqual(service.closeOwner(other),{failed:[]});assert.equal(instances[0].messages.length,1);
 assert.deepEqual(service.closeOwner(owner),{failed:[]});assert.ok(instances.every(x=>x.messages.at(-1).type==='stop'));
 for(const child of instances)child.emit('close',0);service.close();assert.throws(()=>start(service),/已关闭/);
});
test('reports helper errors and unexpected exits without leaking details',()=>{
 const {service,instances}=fixture(),events=[];start(service,e=>events.push(e));instances[0].emit('error',Error('private'));instances[0].emit('close',1);
 assert.equal(events.at(-1).type,'exit');assert.ok(events.some(x=>x.type==='error'));assert.doesNotMatch(JSON.stringify(events),/private/);
});
test('startup timeout reports failure and kills only its own helper; late started is ignored',async()=>{
 const {service,instances}=fixture({startupTimeoutMs:20}),events=[];
 const {id}=start(service,e=>events.push(e));
 await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(instances[0].killed,1);
 assert.match(events[0].message,/启动超时/);
 instances[0].emit('message',{type:'started'});
 assert.ok(!events.some(e=>e.type==='started'));
 assert.throws(()=>service.write({owner,id,data:'x'}),/停止/);
 instances[0].emit('close',1);
 assert.equal(events.at(-1).type,'exit');
});
test('helper started clears its timeout',async()=>{
 const {service,instances}=fixture({startupTimeoutMs:20}),events=[];
 start(service,e=>events.push(e));instances[0].emit('message',{type:'started'});
 await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(instances[0].killed,0);
 assert.equal(events[0].type,'started');
 instances[0].emit('message',{type:'exit',exitCode:0});instances[0].emit('close',0);
});
