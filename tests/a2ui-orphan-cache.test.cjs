'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('orphaned A2UI drafts survive view closure and warn before unload',()=>{
 const src=fs.readFileSync('renderer/app.js','utf8'),start=src.indexOf('const orphanBackupsBySession='),end=src.indexOf('function showStructuredJournal',start);assert.ok(start>=0&&end>start);let beforeUnload,closed=0;
 const sandbox={window:{addEventListener(type,fn){if(type==='beforeunload')beforeUnload=fn;}},structuredA2ui:{sessionId:'s1',lease:'lease',view:{hasOrphanedDrafts:()=>true,captureOrphanRecovery:()=>[{surfaceId:'s',generation:1,entries:[['/value','local']]}],close(){closed++;}},registry:{closeOwner(){closed++;}}}};
 vm.runInNewContext(src.slice(start,end)+';this.closeView=closeStructuredA2ui;this.backups=orphanBackupsBySession;',sandbox);let prevented=false;const event={preventDefault(){prevented=true;},returnValue:null};beforeUnload(event);assert.equal(prevented,true);
 sandbox.closeView();assert.equal(closed,2);assert.equal(sandbox.backups.get('s1')[0].entries[0][1],'local');prevented=false;beforeUnload(event);assert.equal(prevented,true);
 sandbox.backups.clear();sandbox.structuredA2ui={sessionId:'s2',view:{hasOrphanedDrafts:()=>true,captureOrphanRecovery:()=>[{surfaceId:'x',generation:1,entries:[]}],close(){}},registry:{closeOwner(){}}};sandbox.closeView(true);assert.equal(sandbox.backups.size,0);prevented=false;beforeUnload(event);assert.equal(prevented,false);
});

test('unattached backups block sending before request preparation',async()=>{
 const src=fs.readFileSync('renderer/app.js','utf8'),start=src.indexOf('async function send(options='),end=src.indexOf('function serializeA2uiDirty(',start);assert.ok(start>=0&&end>start);let message='';const state={busy:false,current:{id:'s',engine:'a2a'},attachments:[]};const ctx={state,el:{prompt:{value:'hello'},mode:{value:'a2a'}},deletingSessions:new Set(),orphanBackupsBySession:new Map([['s',[{entries:[['/x','kept']]}]]]),toast:x=>message=x};vm.runInNewContext(src.slice(start,end)+';this.send=send;',ctx);assert.equal(await ctx.send(),false);assert.match(message,/草稿尚未处理/);
});
