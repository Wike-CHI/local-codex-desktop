'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');const {beginTurn}=require('../src/codex-checkpoint.cjs');const {saveSdkEvent}=require('../src/sdk-event-store.cjs');
const {createCodexEvents}=require('../src/codex-events.cjs');
test('tool checkpoint and session event commit together; stdout is not persisted',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-event-'));let store;
 try{store=new Store(root);const s=store.create();store.updateWithCheckpoint(s.id,()=>beginTurn({mode:'codex',target:{}}));
  const event={type:'item.completed',item:{id:'tool-1',type:'command_execution',status:'completed',exit_code:0,command:'secret command',aggregated_output:'private stdout'}};
  const item={id:'turn:tool-1',kind:'command_execution',phase:'completed',command:'secret command',text:'private stdout',status:'completed',exit_code:0};
  const before=JSON.stringify(store.checkpoints.load(s.id));const commit=store.checkpoints.commit;store.checkpoints.commit=()=>{throw Error('injected commit failure')};
  assert.throws(()=>saveSdkEvent(store,s.id,event,item),/injected/);assert.equal(JSON.stringify(store.checkpoints.load(s.id)),before);store.checkpoints.commit=commit;
  saveSdkEvent(store,s.id,event,item);const row=store.checkpoints.load(s.id);assert.equal(row.session.sdkEvents[0].exit_code,0);assert.equal(row.checkpoint.tools[0].status,'completed');assert.doesNotMatch(JSON.stringify(row),/private stdout|secret command/);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('stored file summary keeps redacted paths and operations after reopening',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-file-event-'));let store;
 try{store=new Store(root);const s=store.create();store.updateWithCheckpoint(s.id,()=>beginTurn({mode:'codex',target:{}}));
  const event={type:'item.completed',item:{id:'file-1',type:'file_change',status:'completed',changes:[{kind:'update',path:'src/private-password-value.js'}]}};
  let item;createCodexEvents(x=>{item=x},{secrets:['private-password-value']})(event);saveSdkEvent(store,s.id,event,item,['private-password-value']);
  store.close();store=new Store(root);const row=store.checkpoints.load(s.id);assert.match(row.session.sdkEvents[0].text,/修改 · src\/\[已隐藏\]\.js/);assert.doesNotMatch(JSON.stringify(row),/private-password-value/);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});
