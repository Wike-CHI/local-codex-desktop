'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {createCodexEvents}=require('../src/codex-events.cjs');
const {Store}=require('../src/store.cjs');
const {beginTurn}=require('../src/codex-checkpoint.cjs');
const {saveSdkEvent}=require('../src/sdk-event-store.cjs');

test('MCP errors are bounded and redacted for the live event but excluded from session events',()=>{
 const results=[],secret='synthetic-secret-value';const convert=createCodexEvents(x=>results.push(x),{secrets:[secret]});
 const started={type:'item.started',item:{id:'m',type:'mcp_tool_call',server:'server',tool:'tool',status:'in_progress'}};
 const failed={type:'item.completed',item:{...started.item,status:'failed',error:{message:'<script> '+secret+' '+ 'x'.repeat(3000)}}};
 convert(started);convert(failed);assert.equal(results[0].errorText,undefined);assert.equal(results[1].errorText.length,2000);assert.doesNotMatch(results[1].errorText,/synthetic-secret-value/);assert.match(results[1].errorText,/\[已隐藏\]/);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-mcp-error-'));let store;
 try{store=new Store(root);const session=store.create();store.updateWithCheckpoint(session.id,()=>beginTurn({mode:'codex',target:{}}));saveSdkEvent(store,session.id,started,results[0],[secret]);saveSdkEvent(store,session.id,failed,results[1],[secret]);store.close();store=new Store(root);const saved=store.get(session.id).sdkEvents[0];assert.equal(saved.status,'failed');assert.equal(saved.errorText,undefined);assert.equal(saved.text,'server / tool');}finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
 const noError=[];createCodexEvents(x=>noError.push(x))({type:'item.completed',item:{...started.item,status:'failed'}});assert.equal(noError[0].errorText,undefined);
});

test('MCP display details use text and do not enter session event storage',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-mcp-detail-'));let store;
 try{store=new Store(root);const session=store.create();store.updateWithCheckpoint(session.id,()=>beginTurn({mode:'codex',target:{}}));
  const event={type:'item.started',item:{id:'m',type:'mcp_tool_call',server:'s',tool:'t',arguments:{input:'<img src=x>'}}};let item;createCodexEvents(x=>item=x)(event);saveSdkEvent(store,session.id,event,item);assert.match(item.detail,/<img/);assert.equal(store.get(session.id).sdkEvents[0].detail,undefined);
  class Element{constructor(){this.children=[];this.textContent='';}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=x}remove(){}}
  const ui={window:{},document:{createElement:()=>new Element()}};vm.runInNewContext(fs.readFileSync('renderer/sdk-events.js','utf8'),ui);const container=new Element();ui.window.sdkEventView.create(container).upsert(item);const row=container.children[0].children[1].children[0],detail=row.children[2];assert.equal(detail.children[1].textContent,item.detail);assert.equal(detail.children[1].children.length,0);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('MCP error renders as text and survives done reload only until session switch',async()=>{
 class Element{constructor(){this.children=[];this.textContent='';}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}remove(){}}
 const ui={window:{},document:{createElement:()=>new Element()}};vm.runInNewContext(fs.readFileSync('renderer/sdk-events.js','utf8'),ui);const container=new Element(),view=ui.window.sdkEventView.create(container);
 view.upsert({id:'m',kind:'mcp_tool_call',status:'failed',text:'server / tool',errorText:'<script>error</script>'});const [title,body]=container.children[0].children[1].children[0].children;assert.match(title.textContent,/失败/);assert.match(body.textContent,/<script>error<\/script>/);assert.equal(body.children.length,0);
 const src=fs.readFileSync('renderer/app.js','utf8'),handler=src.split('\n').find(line=>line.startsWith('function eventHandler(')),open=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 const liveCommandEvents=new Map(),seen=[],state={current:{id:'s'},streaming:null,busy:false,attachments:[]};
 const context={deletingSessions:new Set(),commandEventsBySession:new Map(),renderGeneration:0,state,liveCommandEvents,inflightDrafts:new Map(),recoverySelections:new Map(),drafts:new Map(),el:{prompt:{value:''}},showSdkEvent:x=>seen.push(x),scrollBottom(){},clearPreview(){},setBusy(){},$:()=>({classList:{add(){}}}),api:{getSession:async id=>({id,sdkEvents:[{id:'m',kind:'mcp_tool_call'}]}),invalidateTerminal(){}},updateSettingsDisplay(){},renderMessages(){for(const item of state.current.sdkEvents)seen.push(item);for(const item of liveCommandEvents.values())seen.push(item);},refreshSessions:async()=>{},resetWorkspaceSearch(){},renderAttachments(){},resizePrompt(){},renderSessions(){},window:{taskUI:{refresh:async()=>{},selectBySession(){}},workspaceEditor:{confirmDiscard:()=>true,close(){}}},toast(){},errorText:String};
 vm.runInNewContext('let sessionLoadSequence=0,fileRequestSequence=0;'+handler+open+';this.handle=eventHandler;this.openSession=openSession;',context);
 context.handle({type:'sdk-event',sessionId:'s',item:{id:'m',kind:'mcp_tool_call',status:'failed',errorText:'failure'}});context.handle({type:'done',sessionId:'s'});await new Promise(r=>setImmediate(r));assert.equal(seen.at(-1).errorText,'failure');assert.equal(state.current.sdkEvents[0].errorText,undefined);await context.openSession('next');assert.equal(liveCommandEvents.size,0);
});
