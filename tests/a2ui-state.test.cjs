'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createRegistry}=require('../renderer/a2ui-state.js');
const create=(id,data={name:'server'})=>({version:'1.0',createSurface:{surfaceId:id,sendDataModel:true,dataModel:data,components:[{id:'root',component:'Text'}]}});
const update=(id,path,value)=>({version:'1.0',updateDataModel:{surfaceId:id,path,value}});
const remove=id=>({version:'1.0',deleteSurface:{surfaceId:id}});
test('sync capture includes only opted-in surface drafts and is a detached snapshot',()=>{
 const state=createRegistry(),a=state.openOwner('a'),b=state.openOwner('b');
 const g=state.apply(a,create('same',{name:'server'}));
 const privateGeneration=state.apply(a,{version:'1.0',createSurface:{surfaceId:'private',dataModel:{name:'private'},components:[]}});
 state.apply(b,create('same',{name:'other owner'}));
 state.draft(a,'same',g,'/name','draft');state.draft(a,'private',privateGeneration,'/name','local private');
 const result=state.captureSync(a);
 assert.deepEqual(JSON.parse(JSON.stringify(result.model)),{version:'1.0',surfaces:{same:{name:'draft'}}});
 assert.deepEqual(result.drafts,[{surfaceId:'same',generation:g,entries:[['/name','draft']]}]);
 result.drafts[0].entries[0][1]='modified';assert.equal(state.snapshot(a).surfaces.same.name,'draft');
 state.apply(a,update('same','/name','remote'));assert.throws(()=>state.captureSync(a),/冲突/);
 state.closeOwner(a);assert.throws(()=>state.captureSync(a),/租约/);
 assert.equal(state.snapshot(b).surfaces.same.name,'other owner');
});
test('restored structured drafts require confirmation and invalid restoration rolls back',()=>{
 const state=createRegistry(),o=state.openOwner('recovery');const g=state.apply(o,create('s',{name:'server'}));
 state.draft(o,'s',g,'/name','existing');
 assert.throws(()=>state.restoreDrafts(o,[{surfaceId:'s',generation:g,entries:[['/name','new']]}]),/先处理/);
 assert.equal(state.snapshot(o).surfaces.s.name,'existing');
 state.discardDraft(o,'s',g,'/name');
 assert.throws(()=>state.restoreDrafts(o,[{surfaceId:'s',generation:g,entries:[['/name','new'],['/__proto__/x','bad']]}]),/路径|不支持/);
 assert.equal(state.snapshot(o).surfaces.s.name,'server');
 state.restoreDrafts(o,[{surfaceId:'s',generation:g,entries:[['/name','recovered']]}]);
 assert.throws(()=>state.captureSync(o),/冲突/);state.confirm(o,'s',g);
 assert.equal(state.captureSync(o).model.surfaces.s.name,'recovered');
});
test('owner-scoped snapshots include drafts, reject conflicts and invalidate old generations',()=>{
 const state=createRegistry(), oa=state.openOwner('owner-a'),ob=state.openOwner('owner-b');const a=state.apply(oa,create('same'));const b=state.apply(ob,create('same',{name:'secret-b'}));
 state.draft(oa,'same',a,'/name','draft-a');
 assert.deepEqual(JSON.parse(JSON.stringify(state.snapshot(oa))),{version:'1.0',surfaces:{same:{name:'draft-a'}}});
 assert.equal(state.snapshot(ob).surfaces.same.name,'secret-b');
 state.apply(oa,update('same','/name','server-update'));assert.throws(()=>state.snapshot(oa),/冲突/);state.confirm(oa,'same',a);assert.equal(state.snapshot(oa).surfaces.same.name,'draft-a');
 state.apply(oa,remove('same'));const next=state.apply(oa,create('same'));assert.equal(next,a+1);assert.throws(()=>state.draft(oa,'same',a,'/name','stale'),/已更改/);assert.equal(state.snapshot(ob).surfaces.same.name,'secret-b');assert.equal(b,1);
});
test('individual invalid messages are atomic; later messages remain applicable',()=>{
 const state=createRegistry(),o=state.openOwner('owner');state.apply(o,create('s',{outer:{name:'old'}}));
 const results=state.applyBatch(o,[update('s','/outer/name','new'),update('s','/outer/name/value','bad'),update('s','/outer/name','last')]);
 assert.deepEqual(results.map(x=>x.ok),[true,false,true]);assert.equal(state.snapshot(o).surfaces.s.outer.name,'last');
 state.apply(o,update('s','/outer/missing/value','created'));assert.equal(state.snapshot(o).surfaces.s.outer.missing.value,'created');
 assert.throws(()=>state.apply(o,update('s','/__proto__/poison',true)),/不支持/);assert.equal({}.poison,undefined);
});
test('ambiguous overlays fail closed without discarding drafts',()=>{
 const state=createRegistry(),o=state.openOwner('o');const g=state.apply(o,create('s',{parent:{child:'before'}}));
 state.draft(o,'s',g,'/parent/child','local');state.apply(o,update('s','/parent',null));state.confirm(o,'s',g);
 assert.throws(()=>state.snapshot(o),/父级/);
 state.apply(o,update('s','/parent',{child:'remote'}));state.confirm(o,'s',g);assert.equal(state.snapshot(o).surfaces.s.parent.child,'local');
 state.draft(o,'s',g,'/parent',{child:'other'});assert.throws(()=>state.snapshot(o),/重叠/);
});
test('oversized complete model is rejected atomically and root replacement recovers',()=>{
 const state=createRegistry(),o=state.openOwner('o');state.apply(o,create('s',{first:'x'.repeat(120000)}));
 assert.throws(()=>state.apply(o,update('s','/second','y'.repeat(100000))),/过大/);
 assert.equal(state.snapshot(o).surfaces.s.first.length,120000);assert.equal(Object.hasOwn(state.snapshot(o).surfaces.s,'second'),false);
 state.apply(o,update('s','/',{recovered:true}));assert.deepEqual(state.snapshot(o).surfaces.s,{recovered:true});
});
test('history budgets recover with epoch rotation and preserve active surfaces and drafts',()=>{
 const state=createRegistry(),old=state.openOwner('o');const g=state.apply(old,create('s',{value:1}));state.draft(old,'s',g,'/value',2);
 assert.throws(()=>state.apply(old,update('s','/'+('x'.repeat(1024)),null)),/路径/);
 for(let i=0;i<255;i++){const id='new'+i;state.apply(old,create(id));state.apply(old,remove(id));}
 assert.throws(()=>state.apply(old,create('excess')),/历史/);
 const next=state.rotateOwner(old);assert.throws(()=>state.apply(old,update('s','/value',9)),/租约/);assert.throws(()=>state.snapshot(old),/租约/);
 assert.equal(state.snapshot(next).surfaces.s.value,2);state.apply(next,create('excess'));assert.equal(state.snapshot(next).surfaces.excess.name,'server');
});
test('owner close releases capacity and stale leases cannot operate after reopening identity',()=>{
 const state=createRegistry(), leases=[];for(let i=0;i<32;i++)leases.push(state.openOwner('owner-'+i));
 assert.throws(()=>state.openOwner('overflow'),/数量/);assert.throws(()=>state.openOwner('owner-0'),/已打开/);
 state.apply(leases[0],create('s'));state.closeOwner(leases[0]);const replacement=state.openOwner('owner-0');state.apply(replacement,create('s',{name:'new'}));
 for(const action of [()=>state.apply(leases[0],update('s','/name','late')),()=>state.applyBatch(leases[0],[]),()=>state.snapshot(leases[0]),()=>state.closeOwner(leases[0]),()=>state.rotateOwner(leases[0])])assert.throws(action,/租约/);
 assert.equal(state.snapshot(replacement).surfaces.s.name,'new');state.closeOwner(leases[1]);assert.ok(state.openOwner('overflow'));
 assert.throws(()=>state.apply('owner-0',create('bad')),/租约/);
});
test('update history is bounded with failure leaving the model unchanged',()=>{
 const state=createRegistry(),o=state.openOwner('o');state.apply(o,create('s',{value:1}));
 const key='/'+('x'.repeat(1000));let n=0;while(true){try{state.apply(o,update('s',key,null));n++;}catch(e){assert.match(e.message,/历史/);break;}}
 assert.ok(n>0&&n<10000);assert.deepEqual(state.snapshot(o).surfaces.s,{value:1});
 const next=state.rotateOwner(o);state.apply(next,update('s','/value',3));assert.equal(state.snapshot(next).surfaces.s.value,3);
});
test('rotation preserves unresolved conflicts until the new owner confirms them',()=>{
 const state=createRegistry(),o=state.openOwner('o'),g=state.apply(o,create('s'));state.draft(o,'s',g,'/name','draft');state.apply(o,update('s','/name','server'));
 const next=state.rotateOwner(o);assert.throws(()=>state.snapshot(next),/冲突/);state.confirm(next,'s',g);assert.equal(state.snapshot(next).surfaces.s.name,'draft');
});
