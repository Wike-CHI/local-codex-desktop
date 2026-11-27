'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
 const elems=new Map();class Element{constructor(){this.handlers={};this.children=[];this.classList={hidden:false,add:()=>{},remove:()=>{},contains:()=>false};this.value='';}addEventListener(n,fn){this.handlers[n]=fn;}append(...v){this.children.push(...v);}replaceChildren(){this.children=[];}showModal(){}focus(){}}
 const get=s=>{if(!elems.has(s))elems.set(s,new Element());return elems.get(s)};const doc={createElement:()=>new Element(),body:new Element()};let opened=[],dirty=false,reads=[];
 const api={listWorkspace:async()=>[{name:'a.txt',path:'a',isDirectory:false},{name:'b.txt',path:'b',isDirectory:false}],readWorkspaceFile:path=>new Promise((resolve,reject)=>reads.push({path,resolve,reject})),searchWorkspace:async()=>({matches:[{path:'a.txt',line:1,column:1,preview:'a',revision:'v1'}],skipped:{changed:2}}),cancelWorkspaceSearch:async()=>{}};
 const editor={confirmDiscard:()=>!dirty,close(){},open(file){opened.push(file.path)}};
 const state={current:{id:'s',workspace:'C:\\workspace'},settings:{}};
 const src=fs.readFileSync('renderer/app.js','utf8');const files=src.slice(src.indexOf('let fileLocation=null'),src.indexOf('const cloudDialog='));const search=src.slice(src.indexOf('let activeWorkspaceSearch=null'),src.indexOf('window.workspaceCommand?.init'));
 const context={$:get,document:doc,window:{workspaceEditor:editor},api,state,node:()=>new Element(),crypto:{randomUUID:()=>'request'},toast(){},errorText:e=>String(e),console};
 vm.runInNewContext('let fileRequestSequence=0;'+files+search+';this.resetWorkspaceSearch=resetWorkspaceSearch;',context);
 return {get,reads,opened,state,reset:()=>context.resetWorkspaceSearch(),setDirty:value=>{dirty=value}};
}
test('late file reads retain newly edited content and latest click wins',async()=>{
 const f=fixture();f.get('#files-open').handlers.click();await tick();const [a,b]=f.get('#file-list').children;
 a.handlers.click();f.setDirty(true);f.reads[0].resolve({path:'a'});await tick();assert.deepEqual(f.opened,[]);
 f.setDirty(false);a.handlers.click();b.handlers.click();f.reads[2].resolve({path:'b'});await tick();f.reads[1].resolve({path:'a'});await tick();assert.deepEqual(f.opened,['b']);
 a.handlers.click();f.get('#file-preview-close').handlers.click();f.reads[3].resolve({path:'a'});await tick();assert.deepEqual(f.opened,['b']);
});
test('late search click checks for edits before applying the result',async()=>{
 const f=fixture();f.get('#workspace-search-query').value='a';await f.get('#workspace-search-form').handlers.submit({preventDefault(){}});f.get('#workspace-search-results').children[0].handlers.click();f.setDirty(true);f.reads[0].resolve({path:'a',revision:'v1'});await tick();assert.deepEqual(f.opened,[]);
});

test('stale search results never replace an unsaved editor; unchanged results still navigate',async()=>{
 const f=fixture();f.get('#workspace-search-query').value='a';await f.get('#workspace-search-form').handlers.submit({preventDefault(){}});const button=f.get('#workspace-search-results').children[0];
 f.setDirty(true);button.handlers.click();f.reads[0].resolve({path:'a',revision:'v2'});await tick();assert.deepEqual(f.opened,[]);assert.match(f.get('#workspace-search-status').textContent,/文件已变化，请重新搜索/);
 f.setDirty(false);button.handlers.click();f.reads[1].resolve({path:'a',revision:'v1'});await tick();assert.deepEqual(f.opened,['a']);
});

test('new search, cancel, reset or session change invalidate late search navigation and errors',async()=>{
 for(const invalidate of ['search','cancel','reset','session'])for(const outcome of ['success','error']){
  const f=fixture();f.get('#workspace-search-query').value='a';await f.get('#workspace-search-form').handlers.submit({preventDefault(){}});
  assert.match(f.get('#workspace-search-status').textContent,/读取期间发生变化 2/);
  const old=f.get('#workspace-search-results').children[0];old.handlers.click();
  if(invalidate==='search')await f.get('#workspace-search-form').handlers.submit({preventDefault(){}});
  else if(invalidate==='cancel')f.get('#workspace-search-cancel').handlers.click();
  else if(invalidate==='reset')f.reset();
  else f.state.current={id:'another'};
  const status=f.get('#workspace-search-status').textContent;
  if(outcome==='success')f.reads[0].resolve({path:'a',revision:'v1'});else f.reads[0].reject(new Error('late failure'));
  await tick();assert.deepEqual(f.opened,[]);assert.equal(f.get('#file-error').textContent,undefined);assert.equal(f.get('#workspace-search-status').textContent,status);
  if(invalidate!=='session'){old.handlers.click();assert.equal(f.reads.length,1,'stale button must not start another read');}
 }
});

test('session switch rechecks the editor after loading and ignores stale session loads',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8');const body=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 let dirty=false,closed=0;const pending=[],state={busy:false,current:{id:'old'},attachments:[]};
 const editor={confirmDiscard:()=>!dirty,close(){closed++}};
 const context={deletingSessions:new Set(),commandEventsBySession:new Map(),state,liveCommandEvents:new Map(),window:{workspaceEditor:editor,taskUI:{selectBySession(){}}},api:{getSession:id=>new Promise(resolve=>pending.push({id,resolve})),invalidateTerminal(){}},resetWorkspaceSearch(){},drafts:new Map(),el:{prompt:{value:''}},renderAttachments(){},resizePrompt(){},updateSettingsDisplay(){},renderSessions(){},renderMessages(){},toast(){},errorText:e=>String(e),$:()=>({classList:{add(){}}})};
 vm.runInNewContext('let fileRequestSequence=0,sessionLoadSequence=0;'+body+';this.openSession=openSession;',context);
 const first=context.openSession('a');dirty=true;pending[0].resolve({id:'a'});await first;assert.equal(state.current.id,'old');assert.equal(closed,0);
 dirty=false;const second=context.openSession('a'),third=context.openSession('b');pending[2].resolve({id:'b'});await third;pending[1].resolve({id:'a'});await second;assert.equal(state.current.id,'b');assert.equal(closed,1);
});

test('session load does not interrupt a generation started while it was pending',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8');const body=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 const state={busy:false,current:{id:'old'},streaming:{text:'in progress'},attachments:[]};let resolve,closed=0;
 const context={deletingSessions:new Set(),state,window:{workspaceEditor:{confirmDiscard:()=>true,close:()=>closed++}},api:{getSession:()=>new Promise(r=>resolve=r)},toast(){},errorText:e=>String(e)};
 vm.runInNewContext('let fileRequestSequence=0,sessionLoadSequence=0;'+body+';this.openSession=openSession;',context);
 const call=context.openSession('next');state.busy=true;resolve({id:'next'});await call;
 assert.equal(state.current.id,'old');assert.deepEqual(state.streaming,{text:'in progress'});assert.equal(closed,0);
});

test('deleting a session invalidates loads started before or during deletion',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8');
 const sessions=src.slice(src.indexOf('function renderSessions()'),src.indexOf('const liveCommandEvents='));
 const render=sessions.slice(0,sessions.indexOf('\n'));
 const open=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 for(const loadBeforeDelete of [true,false]){
  let resolveGet,resolveDelete;const state={busy:false,current:{id:'old'},sessions:[{id:'a',title:'A'}],attachments:[]};
  class Element{constructor(){this.children=[];this.handlers={};this.style={};this.classList={add(){}};}addEventListener(n,fn){this.handlers[n]=fn;}append(...items){this.children.push(...items);}replaceChildren(){this.children=[];}setAttribute(){}}
  const list=new Element(),count=new Element(),el={sessions:list,prompt:{value:''}};
  const context={orphanBackupsBySession:new Map(),structuredA2ui:null,closeStructuredA2ui(){},deletingSessions:new Set(),state,el,node:()=>new Element(),$:selector=>selector==='#session-count'?count:new Element(),confirm:()=>true,toast(){},errorText:String,commandEventsBySession:new Map(),liveCommandEvents:new Map(),a2uiDirtyBySession:new Map(),a2uiActionConflicts:new Map(),failedDrafts:new Map(),inflightDrafts:new Map(),recoverySelections:new Map(),cleanupWarnings:new Map(),dismissedCleanupWarnings:new Map(),cleanupGenerations:new Map(),cleanupVersions:new Map(),drafts:new Map(),api:{getSession:()=>new Promise(r=>resolveGet=r),deleteSession:()=>new Promise(r=>resolveDelete=r),invalidateTerminal(){}},refreshSessions:async()=>{state.sessions=[]},renderMessages(){},resetWorkspaceSearch(){},renderAttachments(){},resizePrompt(){},updateSettingsDisplay(){},window:{workspaceEditor:{confirmDiscard:()=>true,close(){}},taskUI:{selectBySession(){}}}};
  vm.runInNewContext('let fileRequestSequence=0,sessionLoadSequence=0;'+render+open+';this.renderSessions=renderSessions;this.openSession=openSession;',context);
  context.renderSessions();const remove=list.children[0].children[1].handlers.click;
  let loading;if(loadBeforeDelete)loading=context.openSession('a');const deleting=remove();if(!loadBeforeDelete)loading=context.openSession('a');
  if(loadBeforeDelete)resolveGet({id:'a'});await loading;
  assert.equal(state.current.id,'old','a load must not open the session while deletion is pending');
  resolveDelete();await deleting;
  assert.equal(state.current.id,'old','a late load must not reopen the deleted session');
 }
});

test('a failed delete allows the session to be opened again',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8');const render=src.split('\n').find(line=>line.startsWith('function renderSessions()'));
 const open=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 class Element{constructor(){this.children=[];this.handlers={};this.style={};this.classList={add(){}};}addEventListener(n,fn){this.handlers[n]=fn;}append(...x){this.children.push(...x);}replaceChildren(){this.children=[];}setAttribute(){}}
 const state={busy:false,current:{id:'old'},sessions:[{id:'a'}],attachments:[]},list=new Element(),el={sessions:list,prompt:{value:''}};let rejectDelete,reads=0;
 const context={orphanBackupsBySession:new Map(),structuredA2ui:null,closeStructuredA2ui(){},deletingSessions:new Set(),state,el,node:()=>new Element(),$:()=>new Element(),confirm:()=>true,toast(){},errorText:String,commandEventsBySession:new Map(),liveCommandEvents:new Map(),drafts:new Map(),api:{getSession:async id=>{reads++;return {id}},deleteSession:()=>new Promise((_,reject)=>rejectDelete=reject),invalidateTerminal(){}},resetWorkspaceSearch(){},renderAttachments(){},resizePrompt(){},updateSettingsDisplay(){},renderMessages(){},window:{workspaceEditor:{confirmDiscard:()=>true,close(){}},taskUI:{selectBySession(){}}}};
 vm.runInNewContext('let fileRequestSequence=0,sessionLoadSequence=0;'+render+open+';this.renderSessions=renderSessions;this.openSession=openSession;',context);
 context.renderSessions();const deleting=list.children[0].children[1].handlers.click();await context.openSession('a');assert.equal(reads,0);rejectDelete(Error('failed'));await deleting;await context.openSession('a');assert.equal(reads,1);assert.equal(state.current.id,'a');
});

test('task selection does not fill an old session when switching is cancelled or fails',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8');const line=src.split('\n').find(x=>x.startsWith("window.addEventListener('task-selected'"));let handler,opened=false;
 const state={busy:false,current:{id:'old',messages:[]}},el={prompt:{value:'',focus(){}}};
 const context={window:{addEventListener:(_,fn)=>handler=fn},state,el,refreshSessions:async()=>{},openSession:async()=>opened,resizePrompt(){},toast(){},errorText:e=>String(e)};
 vm.runInNewContext('let taskSelectionSequence=0,sessionLoadSequence=0;'+line,context);
 const event={detail:{task:{sessionId:'new',status:'pending',goal:'new goal'}},preventDefault(){}};
 await handler(event);assert.equal(el.prompt.value,'');opened=true;await handler(event);assert.equal(el.prompt.value,'');
 state.current={id:'new',messages:[]};await handler(event);assert.equal(el.prompt.value,'new goal');
});

test('session-backed task selection waits for successful session switch before updating sidebar',()=>{
 const src=fs.readFileSync('renderer/tasks.js','utf8');const body=src.slice(src.indexOf('function dispatch(task)'),src.indexOf('function render()'));let selectedMarker;
 const context={window:{dispatchEvent:()=>true},CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts.detail}},render(){},getSelected(){return selectedMarker}};
 vm.runInNewContext('let selected={id:"old"},selectedSession="old";'+body+';this.dispatch=dispatch;this.getSelected=()=>selected.id;',context);
 context.dispatch({id:'new',sessionId:'new'});assert.equal(context.getSelected(),'old');
});

test('new task click invalidates the prior session load before its own refresh completes',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8'),body=src.slice(src.indexOf('async function openSession('),src.indexOf('async function createSession('));
 const line=src.split('\n').find(x=>x.startsWith("window.addEventListener('task-selected'"));
 let handler,resolveA,failRefresh,refreshCount=0;const state={busy:false,current:{id:'old',messages:[]},attachments:[]},el={prompt:{value:'',focus(){}}};
 const context={deletingSessions:new Set(),commandEventsBySession:new Map(),state,el,window:{addEventListener:(_,fn)=>handler=fn,workspaceEditor:{confirmDiscard:()=>true,close(){}},taskUI:{selectBySession(){}}},api:{getSession:()=>new Promise(resolve=>resolveA=resolve),invalidateTerminal(){}},refreshSessions:()=>++refreshCount===1?Promise.resolve():new Promise((_,reject)=>failRefresh=reject),resetWorkspaceSearch(){},drafts:new Map(),renderAttachments(){},resizePrompt(){},updateSettingsDisplay(){},renderSessions(){},renderMessages(){},toast(){},errorText:e=>String(e),$:()=>({classList:{add(){}}})};
 vm.runInNewContext('let fileRequestSequence=0,sessionLoadSequence=0,taskSelectionSequence=0;'+body+line,context);
 const event=id=>({detail:{task:{sessionId:id,status:'pending',goal:id}},preventDefault(){}});
 const a=handler(event('a'));await tick();assert.equal(typeof resolveA,'function');const b=handler(event('b'));resolveA({id:'a',messages:[]});await a;assert.equal(state.current.id,'old');
 failRefresh(Error('offline'));await b;assert.equal(state.current.id,'old');assert.equal(el.prompt.value,'');
});
