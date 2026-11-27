'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('command snapshots and usage render as text, replacing the same row',()=>{
 class Element{constructor(){this.children=[];this.textContent='';}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}remove(){}}
 const context={window:{},document:{createElement:()=>new Element()}};vm.runInNewContext(fs.readFileSync('renderer/sdk-events.js','utf8'),context);
 const container=new Element(),view=context.window.sdkEventView.create(container);
 view.upsert({id:'a',kind:'command_execution',phase:'started',command:'echo <img src=x>',text:''});
 view.upsert({id:'a',kind:'command_execution',phase:'completed',command:'echo <img src=x>',text:'<script>bad</script>',exit_code:1});
 const rows=container.children[0].children[1];assert.equal(rows.children.length,1);const [title,body]=rows.children[0].children;
 assert.match(title.textContent,/失败/);assert.match(body.textContent,/<img/);assert.match(body.textContent,/<script>/);assert.match(body.textContent,/退出码：1/);assert.equal(body.children.length,0);
 const output='start'+'.'.repeat(390)+'\n… 已省略 5000 字符 …\n'+'.'.repeat(1450)+'BUILD FAILED';
 view.upsert({id:'a',kind:'command_execution',phase:'completed',command:'build',text:output,exit_code:1});
 assert.match(rows.children[0].children[1].textContent,/BUILD FAILED/);assert.match(rows.children[0].children[1].textContent,/已省略 5000 字符/);
 view.upsert({id:'u',kind:'usage',phase:'completed',usage:{input_tokens:4,cache_write_input_tokens:2,reasoning_output_tokens:3,output_tokens:-1,evil:99}});
 const usage=rows.children[1].children[1].textContent;assert.match(usage,/cache_write_input_tokens: 2/);assert.match(usage,/reasoning_output_tokens: 3/);assert.doesNotMatch(usage,/evil|output_tokens: -1/);
});

test('runtime command details are isolated by session and restored when returning',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8');
 const render=src.slice(src.indexOf('function renderMessages()'),src.indexOf('async function openSession('));
 const open=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 const seen=[],state={busy:false,current:{id:'a',messages:[],sdkEvents:[{id:'x',kind:'command_execution'}]},attachments:[]};
 const context={deletingSessions:new Set(),orphanBackupsBySession:new Map(),commandEventsBySession:new Map(),state,liveCommandEvents:new Map([['x',{id:'x',kind:'command_execution',command:'live command',text:'live output'}]]),a2uiDirtyBySession:new Map(),drafts:new Map(),el:{messages:{replaceChildren(){},append(){}},title:{},prompt:{value:''}},window:{messageRenderer:{createContext:()=>({})},workspaceEditor:{confirmDiscard:()=>true,close(){}},taskUI:{selectBySession(){}}},renderCleanupWarnings(){},renderFailedDrafts(){},showStructuredJournal(){},welcome(){},showSdkEvent:x=>seen.push(x),scrollBottom(){},api:{getSession:async id=>({id}),invalidateTerminal(){}},resetWorkspaceSearch(){},renderAttachments(){},resizePrompt(){},updateSettingsDisplay(){},renderSessions(){},toast(){},errorText:String,$:()=>({classList:{add(){}}})};
 const orphanRenderer=src.slice(src.indexOf('function renderUnattachedOrphans('),src.indexOf('function closeStructuredA2ui('));
 vm.runInNewContext('let sdkEventRows=null,a2uiContext,fileRequestSequence=0,sessionLoadSequence=0;'+orphanRenderer+render+open+';this.renderMessages=renderMessages;this.openSession=openSession;',context);
 context.renderMessages();assert.equal(seen.at(-1).command,'live command');await context.openSession('b');assert.equal(context.liveCommandEvents.size,0);context.liveCommandEvents.set('other',{id:'other',kind:'command_execution',text:'other output'});await context.openSession('a');assert.equal(context.liveCommandEvents.size,1);assert.equal(context.liveCommandEvents.get('x').text,'live output');assert.equal(context.liveCommandEvents.has('other'),false);for(let i=0;i<12;i++){context.liveCommandEvents.set('run-'+i,{id:'run-'+i,kind:'command_execution',text:'bounded'});await context.openSession('session-'+i);}assert.ok(context.commandEventsBySession.size<=10);await context.openSession('a');assert.equal(context.liveCommandEvents.size,0);
});
test('done reload renders the latest live command without persisting it',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8'),handler=src.split('\n').find(line=>line.startsWith('function eventHandler('));
 const liveCommandEvents=new Map(),seen=[],state={current:{id:'s'},streaming:null};
 const context={state,renderGeneration:0,sessionLoadSequence:0,liveCommandEvents,inflightDrafts:new Map(),recoverySelections:new Map(),showSdkEvent:x=>seen.push(x),scrollBottom(){},clearPreview(){},setBusy(){},$:()=>({}),api:{getSession:async()=>({id:'s',sdkEvents:[{id:'x',kind:'command_execution'}]})},updateSettingsDisplay(){},renderMessages(){for(const item of state.current.sdkEvents)seen.push(item);for(const item of liveCommandEvents.values())seen.push(item);},refreshSessions:async()=>{},window:{taskUI:{refresh:async()=>{}}},toast(){},errorText:String};
 vm.runInNewContext(handler+';this.handle=eventHandler;',context);
 context.handle({type:'sdk-event',sessionId:'s',item:{id:'x',kind:'command_execution',command:'initial'}});
 context.handle({type:'sdk-event',sessionId:'s',item:{id:'x',kind:'command_execution',command:'final',text:'output'}});
 context.handle({type:'done',sessionId:'s'});await new Promise(r=>setImmediate(r));
 assert.equal(liveCommandEvents.size,1);assert.equal(seen.at(-1).command,'final');assert.equal(state.current.sdkEvents[0].command,undefined);
});

test('late done reload cannot replace a subsequent active streamed reply',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8'),handler=src.split('\n').find(line=>line.startsWith('function eventHandler('));let resolve,rendered=0;
 const state={current:{id:'s',messages:[]},busy:true,streaming:null},stream={dataset:{raw:''}};
 const context={state,renderGeneration:1,sessionLoadSequence:0,liveCommandEvents:new Map(),inflightDrafts:new Map(),recoverySelections:new Map(),scrollBottom(){},clearPreview(){},setBusy(value){state.busy=value;},$:()=>({}),api:{getSession:()=>new Promise(r=>resolve=r)},updateSettingsDisplay(){},renderMessages(){rendered++;},refreshSessions:async()=>{},appendMessage:()=>stream,window:{messageRenderer:{schedule(){},flush(){}},taskUI:{refresh:async()=>{}}},toast(){},errorText:String};
 vm.runInNewContext(handler+';this.handle=eventHandler;',context);
 context.handle({type:'done',sessionId:'s'});context.renderGeneration++;state.busy=true;context.handle({type:'delta',sessionId:'s',text:'new output'});resolve({id:'s',messages:[{content:'old'}]});await new Promise(r=>setImmediate(r));
 assert.equal(rendered,0);assert.equal(state.streaming,stream);assert.equal(stream.dataset.raw,'new output');assert.equal(state.current.messages.length,0);
});
test('A2A connection change reports a fixed actionable message without displaying raw error',()=>{
 const src=fs.readFileSync('renderer/app.js','utf8'),handler=src.split('\n').find(line=>line.startsWith('function eventHandler('));let message;
 const context={state:{current:{id:'s'},streaming:null},inflightDrafts:new Map(),clearPreview(){},toast(value){message=value;},formatContent:String,window:{messageRenderer:{flush(){}}}};
 vm.runInNewContext(handler+';this.handle=eventHandler;',context);context.handle({type:'error',sessionId:'s',code:'A2A_CONNECTION_CHANGED',message:'untrusted sensitive value'});assert.match(message,/新建会话.*重新绑定/);assert.doesNotMatch(message,/untrusted/);
});
