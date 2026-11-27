const test=require('node:test'),assert=require('node:assert/strict');
const {createRegistry}=require('../renderer/a2ui-state.js');
const create={version:'1.0',createSurface:{surfaceId:'s',sendDataModel:true,dataModel:{a:'A',b:'B'},components:[]}};
const update=value=>({version:'1.0',updateDataModel:{surfaceId:'s',path:'/a',value}});
test('submission only clears unchanged submitted paths of same surface generation',()=>{
 const r=createRegistry(),o=r.openOwner('owner'),g=r.apply(o,create);r.draft(o,'s',g,'/a','one');r.draft(o,'s',g,'/b','two');
 const old=r.captureSubmission(o,'s',g,[['/a','one']]);r.draft(o,'s',g,'/a','one');assert.deepEqual(r.commitSubmission(o,old),[]);assert.equal(r.snapshot(o).surfaces.s.a,'one');
 const ticket=r.captureSubmission(o,'s',g,[['/a','one']]);assert.deepEqual(r.commitSubmission(o,ticket),['/a']);assert.deepEqual(r.snapshot(o).surfaces.s,{a:'one',b:'two'});assert.throws(()=>r.commitSubmission(o,ticket),/凭据/);
 r.draft(o,'s',g,'/a','new');const conflict=r.captureSubmission(o,'s',g,[['/a','new']]);r.apply(o,update('remote'));assert.deepEqual(r.commitSubmission(o,conflict),[]);assert.throws(()=>r.snapshot(o),/冲突/);
 r.confirm(o,'s',g);const deleted=r.captureSubmission(o,'s',g,[['/a','new']]);r.apply(o,{version:'1.0',deleteSurface:{surfaceId:'s'}});r.apply(o,create);r.draft(o,'s',g+1,'/a','fresh');assert.deepEqual(r.commitSubmission(o,deleted),[]);assert.equal(r.snapshot(o).surfaces.s.a,'fresh');
});
test('commit promotes accepted edits without clobbering unrelated server updates',()=>{
 const r=createRegistry(),o=r.openOwner('owner2'),g=r.apply(o,create);r.draft(o,'s',g,'/a','accepted');r.draft(o,'s',g,'/b','pending');const t=r.captureSubmission(o,'s',g,[['/a','accepted']]);r.apply(o,{version:'1.0',updateDataModel:{surfaceId:'s',path:'/other',value:'server'}});assert.deepEqual(r.commitSubmission(o,t),['/a']);assert.deepEqual(r.snapshot(o).surfaces.s,{a:'accepted',b:'pending',other:'server'});
});
test('failed baseline promotion leaves both server state and edits intact and can retry',()=>{
 const r=createRegistry(),o=r.openOwner('owner3'),g=r.apply(o,{version:'1.0',createSurface:{surfaceId:'s',sendDataModel:true,dataModel:{a:'a',b:'x'.repeat(100000)},components:[]}});r.draft(o,'s',g,'/a','z'.repeat(90000));const ticket=r.captureSubmission(o,'s',g,[['/a','z'.repeat(90000)]]);r.apply(o,{version:'1.0',updateDataModel:{surfaceId:'s',path:'/b',value:'x'.repeat(120000)}});assert.throws(()=>r.commitSubmission(o,ticket),/过大/);assert.equal(r.inspect(o).get('s').data.a,'a');r.apply(o,{version:'1.0',updateDataModel:{surfaceId:'s',path:'/b',value:'x'.repeat(100000)}});assert.deepEqual(r.commitSubmission(o,ticket),['/a']);assert.equal(r.snapshot(o).surfaces.s.a.length,90000);
});
test('overlapping submission paths are rejected atomically regardless of order and can be corrected',()=>{
 for(const reverse of [false,true]){
  const r=createRegistry(),o=r.openOwner('overlap-'+reverse),g=r.apply(o,{version:'1.0',createSurface:{surfaceId:'s',sendDataModel:true,dataModel:{p:{q:'server'}},components:[]}});
  r.draft(o,'s',g,'/p/q','child');r.draft(o,'s',g,'/p',{q:'parent'});
  const entries=[['/p/q','child'],['/p',{q:'parent'}]];if(reverse)entries.reverse();
  assert.throws(()=>r.captureSubmission(o,'s',g,entries),/重叠/);
  assert.deepEqual(r.inspect(o).get('s').data,{p:{q:'server'}});assert.throws(()=>r.snapshot(o),/重叠/);
  assert.equal(r.discardDraft(o,'s',g,'/p'),true);
  const retry=r.captureSubmission(o,'s',g,[['/p/q','child']]);assert.deepEqual(r.commitSubmission(o,retry),['/p/q']);assert.deepEqual(r.snapshot(o).surfaces.s,{p:{q:'child'}});
 }
});
