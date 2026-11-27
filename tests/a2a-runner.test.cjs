'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createConnectionRegistry}=require('../src/a2a-connection-state.cjs');
const {runA2a}=require('../src/a2a-runner.cjs');
const {MIME}=require('../src/a2a-transport.cjs');
async function server(handler){const s=http.createServer(handler);await new Promise(r=>s.listen(0,'127.0.0.1',r));return {url:`http://127.0.0.1:${s.address().port}/`,close:()=>new Promise(r=>s.close(r))};}
function respond(res,request,items){res.writeHead(200,{'Content-Type':'text/event-stream'});for(const result of items)res.write(`data: ${JSON.stringify({jsonrpc:'2.0',id:request.id,result})}\n\n`);res.end();}
function receive(req,handler){let data='';req.setEncoding('utf8');req.on('data',c=>data+=c);req.on('end',()=>handler(JSON.parse(data)));}
test('real transport keeps two session bindings separate and forwards ordered A2UI events',async()=>{
 const calls=[];const make=name=>server((req,res)=>receive(req,request=>{calls.push({name,auth:req.headers.authorization,text:request.params.message.parts[0].text});respond(res,request,[{kind:'artifact-update',taskId:'task',contextId:'ctx',artifact:{artifactId:'art',parts:[{kind:'text',text:name},{kind:'data',metadata:{mimeType:MIME},data:[{createSurface:{surfaceId:name}}]}]}},{kind:'status-update',taskId:'task',contextId:'ctx',status:{state:'completed'},final:true}]);}));
 const a=await make('a'),b=await make('b');try{
  const registry=createConnectionRegistry();registry.configure({id:'A',url:a.url,bearer:'virtual-A'});registry.configure({id:'B',url:b.url,bearer:'virtual-B'});
  const ref=registry.bind('session','A'),other=registry.bind('other','B');const states=[],events=[];
  assert.equal((await runA2a({registry,binding:ref,input:{text:'first'},onState:x=>states.push(x),onEvent:x=>events.push(x)})).phase,'completed');
  await runA2a({registry,binding:other,input:{text:'second'},onState:()=>{}});
  assert.deepEqual(calls,[{name:'a',auth:'Bearer virtual-A',text:'first'},{name:'b',auth:'Bearer virtual-B',text:'second'}]);
  assert.equal(events.find(x=>x.type==='a2ui').owner,JSON.stringify(['session','A',ref.revision]));assert.deepEqual(states.map(x=>x.phase),['running','completed']);
  await assert.rejects(()=>runA2a({registry,binding:{...ref},input:{text:'fake'},onState:()=>{}}),/绑定/);
  registry.configure({id:'A',url:b.url});await assert.rejects(()=>runA2a({registry,binding:ref,input:{text:'stale'},onState:()=>{}}),/绑定/);
 }finally{await a.close();await b.close();}
});
test('unmatched task, missing final and cancellation report unknown without automatic retry',async()=>{
 let calls=0;const srv=await server((req,res)=>receive(req,request=>{calls++;respond(res,request,[{kind:'artifact-update',taskId:'wrong',contextId:'ctx',artifact:{artifactId:'a',parts:[]}}]);}));
 try{const registry=createConnectionRegistry();registry.configure({id:'A',url:srv.url});const ref=registry.bind('s','A'),states=[];
 await assert.rejects(runA2a({registry,binding:ref,input:{text:'x',taskId:'expected',contextId:'ctx'},onState:x=>states.push(x.phase)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(states,['running','unknown']);assert.equal(calls,1);
 }finally{await srv.close();}
 const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield {kind:'status-update',taskId:'t',contextId:'c',status:{state:'working'},final:false};}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A');const states=[];
 await assert.rejects(runA2a({registry,binding:ref,input:{text:'x'},onState:x=>states.push(x.phase)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(states,['running','unknown']);
 const ac=new AbortController();ac.abort();await assert.rejects(runA2a({registry,binding:ref,input:{text:'x'},signal:ac.signal,onState:()=>{}}),{name:'AbortError'});
});
test('stale binding and mid-stream cancellation do not deliver later parts',async()=>{
 let release;const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){const gate=new Promise(r=>release=r);yield {kind:'artifact-update',taskId:'t',contextId:'c',artifact:{artifactId:'a',parts:[{kind:'text',text:'first'}]}};await gate;yield {kind:'artifact-update',taskId:'t',contextId:'c',artifact:{artifactId:'a',parts:[{kind:'text',text:'late'}]}};}})});
 registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A'),events=[],states=[];let notify;const ready=new Promise(r=>notify=r);
 const run=runA2a({registry,binding:ref,input:{text:'x'},onState:x=>states.push(x.phase),onEvent:x=>{if(x.type==='text'){events.push(x.text);notify();}}});await ready;registry.configure({id:'A',url:'new'});release();await assert.rejects(run,{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(events,['first']);assert.deepEqual(states,['running','unknown']);
 const current=registry.bind('s','A'),ac=new AbortController(),states2=[];let ready2;const started=new Promise(r=>ready2=r);
 const run2=runA2a({registry,binding:current,input:{text:'x'},signal:ac.signal,onState:x=>states2.push(x.phase),onEvent:x=>{if(x.type==='text')ready2();}});await started;ac.abort();release();await assert.rejects(run2,{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(states2,['running','unknown']);
});
test('task snapshots deliver ordered artifacts and recognize interrupted task status',async()=>{
 let event;const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield event;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A');
 const out=[],states=[];event={kind:'task',id:'t',contextId:'c',status:{state:'completed',message:{kind:'message',role:'agent',messageId:'m',contextId:'c',taskId:'t',parts:[{kind:'text',text:'status'}]}},artifacts:[{artifactId:'a',parts:[{kind:'text',text:'first'},{kind:'data',metadata:{mimeType:MIME},data:[{createSurface:{surfaceId:'z'}}]}]},{artifactId:'b',parts:[{kind:'text',text:'second'}]}]};
 assert.equal((await runA2a({registry,binding:ref,input:{text:'x'},onState:x=>states.push(x.phase),onEvent:x=>out.push(x)})).phase,'completed');
 const content=out.filter(x=>x.type==='text'||x.type==='a2ui');assert.deepEqual(content.map(x=>x.type==='a2ui'?'surface':x.text),['status','first','surface','second']);assert.deepEqual(content.slice(1).map(x=>x.artifactId),['a','a','b']);assert.deepEqual(states,['running','completed']);
 event={kind:'task',id:'t',contextId:'c',status:{state:'input-required'}};assert.equal((await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{}})).phase,'input-required');
 event={kind:'task',id:'t',contextId:'c',status:{state:'auth-required'}};assert.equal((await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{}})).phase,'auth-required');
});
test('nested status messages must identify the current task and context',async()=>{
 let event;const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield event;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A');
 const invalid=[{kind:'message',role:'agent',messageId:'m',contextId:'other'},{kind:'message',role:'agent',messageId:'m',taskId:'other'},{kind:'message',role:'agent'},{kind:'not-message',role:'agent',messageId:'m'}];
 for(const msg of invalid)for(const kind of ['task','status-update']){
  const status={state:'completed',message:{...msg,parts:[{kind:'text',text:'must-not-deliver'}]}};
  event=kind==='task'?{kind,id:'t',contextId:'c',status}:{kind,taskId:'t',contextId:'c',status,final:true};
  const out=[],states=[];await assert.rejects(runA2a({registry,binding:ref,input:{text:'x'},onState:x=>states.push(x.phase),onEvent:x=>out.push(x)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(out,[]);assert.deepEqual(states,['running','unknown']);
 }
});
test('invalid status/final pair is rejected before any embedded message is delivered',async()=>{
 let event;const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield event;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A');
 for(const [state,final] of [['completed',false],['input-required',false],['working',true]]){
  event={kind:'status-update',taskId:'t',contextId:'c',final,status:{state,message:{kind:'message',role:'agent',messageId:'m',taskId:'t',contextId:'c',parts:[{kind:'text',text:'never'}]}}};const events=[];
  await assert.rejects(runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>events.push(x)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(events,[]);
 }
});
test('file and other structured parts produce bounded user-facing unsupported events, malformed known parts fail before delivery',async()=>{
 let event;const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield event;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A');const events=[];
 event={kind:'task',id:'t',contextId:'c',status:{state:'completed'},artifacts:[{artifactId:'a',parts:[{kind:'file',file:{uri:'https://secret.invalid/key'}},{kind:'data',data:{private:'do not show'}},{kind:'future'}]}]};
 assert.equal((await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>events.push(x)})).phase,'completed');
 const unsupported=events.filter(x=>x.type==='unsupported-part');assert.deepEqual(unsupported.map(x=>x.partKind),['file','data','other']);assert.ok(unsupported.every(x=>x.artifactId==='a'&&x.text));assert.doesNotMatch(JSON.stringify(events),/secret\.invalid|do not show/);
 for(const bad of [{kind:'text',text:3},{kind:'file',file:{uri:'u',bytes:'x'}},{kind:'file',file:{uri:'not-a-uri'}},{kind:'file',file:{bytes:'!notbase64'}},{kind:'data',data:null},{kind:'data',metadata:{mimeType:MIME},data:[null]},{kind:'data',metadata:{mimeType:7},data:{}}]){
  const out=[];event={kind:'artifact-update',taskId:'t',contextId:'c',artifact:{artifactId:'a',parts:[{kind:'text',text:'must-not-appear'},bad]}};
  await assert.rejects(runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>out.push(x)}),{code:'A2A_OUTCOME_UNKNOWN'});assert.deepEqual(out,[]);
 }
});
test('artifact update identifiers and original part indices distinguish replacement, append, snapshots and empty updates',async()=>{
 const artifact=(parts,append)=>({kind:'artifact-update',taskId:'t',contextId:'c',append,artifact:{artifactId:'a',parts}});
 const sequence=[artifact([{kind:'data',data:{value:1}},{kind:'text',text:'one'},{kind:'text',text:'two'}],false),artifact([{kind:'text',text:'replacement'}],false),artifact([{kind:'text',text:'tail'}],true),artifact([],false),{kind:'task',id:'t',contextId:'c',status:{state:'completed'},artifacts:[{artifactId:'a',parts:[{kind:'text',text:'snapshot'}]},{artifactId:'empty',parts:[]}]}];
 const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield* sequence;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A'),events=[];
 await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>events.push(x)});
 const starts=events.filter(x=>x.type==='artifact-update-start');assert.equal(starts.length,6);assert.equal(new Set(starts.map(x=>x.updateId)).size,6);
 const first=events.filter(x=>x.updateId===starts[0].updateId&&x.type!=='artifact-update-start');assert.deepEqual(first.map(x=>x.partIndex),[0,1,2]);assert.deepEqual(first.map(x=>x.type),['unsupported-part','text','text']);assert.ok(first.every(x=>x.append===false&&!x.snapshot));
 assert.equal(starts[1].append,false);assert.equal(starts[2].append,true);assert.equal(starts[3].partCount,0);assert.ok(starts[4].snapshot&&starts[5].snapshot);assert.equal(starts[5].partCount,0);
 assert.deepEqual(events.find(x=>x.type==='artifact-snapshot-start').artifactIds,['a','empty']);
});
test('explicit empty artifact snapshot emits an empty inventory; absent inventory does not',async()=>{
 let event;const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield event;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A');
 const events=[];event={kind:'task',id:'t',contextId:'c',status:{state:'completed'},artifacts:[]};await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>events.push(x)});assert.deepEqual(events,[{type:'artifact-snapshot-start',artifactIds:[]}]);
 events.length=0;delete event.artifacts;await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>events.push(x)});assert.deepEqual(events,[]);
});
test('message snapshots expose validated message identity, part indices and per-update boundaries',async()=>{
 const msg=(id,parts)=>({kind:'message',role:'agent',messageId:id,taskId:'t',contextId:'c',parts});
 const first=msg('same',[{kind:'text',text:'hello'},{kind:'data',data:{private:'x'}},{kind:'text',text:'tail'}]);
 const sequence=[{kind:'task',id:'t',contextId:'c',status:{state:'working',message:first}},
  {kind:'status-update',taskId:'t',contextId:'c',final:false,status:{state:'working',message:first}},
  {kind:'status-update',taskId:'t',contextId:'c',final:true,status:{state:'completed',message:msg('other',[{kind:'text',text:'done'}])}}];
 const registry=createConnectionRegistry({transportFactory:()=>({async *stream(){yield* sequence;}})});registry.configure({id:'A',url:'unused'});const ref=registry.bind('s','A'),events=[];
 await runA2a({registry,binding:ref,input:{text:'x'},onState:()=>{},onEvent:x=>events.push(x)});
 const starts=events.filter(x=>x.type==='message-update-start');assert.deepEqual(starts.map(x=>[x.messageId,x.partCount]),[['same',3],['same',3],['other',1]]);assert.equal(new Set(starts.map(x=>x.updateId)).size,3);
 for(const start of starts){const content=events.filter(x=>x.updateId===start.updateId&&x.type!=='message-update-start');assert.deepEqual(content.map(x=>x.partIndex),start.messageId==='same'?[0,1,2]:[0]);assert.ok(content.every(x=>x.messageId===start.messageId));}
 const content=events.filter(x=>x.type==='text');assert.deepEqual(content.map(x=>x.text),['hello','tail','hello','tail','done']);
});
