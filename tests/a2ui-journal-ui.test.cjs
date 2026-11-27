'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const a2uiState=require('../renderer/a2ui-state.js');
function fixture(){
 const source=fs.readFileSync('renderer/app.js','utf8'),start=source.indexOf('// Structured A2UI is accepted'),end=source.indexOf('function showSdkEvent',start);
 const visible=[],toasts=[];const node=(tag,cls,text)=>({tag,cls,text,children:[],append(...v){this.children.push(...v)},setAttribute(){},addEventListener(type,fn){this[type]=fn;},replaceChildren(){}});
 const state={current:null},el={messages:{append(v){visible.push(v)}}};
 const listeners={};const window={addEventListener(type,fn){listeners[type]=fn;},a2uiState,messageRenderer:{createStructured(_host,registry,lease){return {apply(messages){return registry.applyBatch(lease,messages)},snapshot(){return registry.snapshot(lease)},close(){}};}}};
 const ctx={state,el,window,node,api:{},toast:x=>toasts.push(x),scrollBottom(){},JSON,Number};vm.runInNewContext(source.slice(start,end)+';this.show=showStructuredJournal;this.accept=acceptStructuredEvent;this.getView=()=>structuredA2ui;this.orphans=orphanBackupsBySession;',ctx);
 return {ctx,state,visible,toasts,listeners};
}
const create=(value)=>({version:'1.0',createSurface:{surfaceId:'s',sendDataModel:true,dataModel:{value},components:[{id:'root',component:'Text',text:{'@path':'/value'}}]}});
test('beforeunload protects an orphaned structured draft',()=>{const f=fixture();let prevented=false;const event={preventDefault(){prevented=true},returnValue:undefined};f.listeners.beforeunload(event);assert.equal(prevented,false);f.ctx.orphans.set('one',[]);f.listeners.beforeunload(event);assert.equal(prevented,true);assert.equal(event.returnValue,'');});
test('committed journal replay isolates same surface across sessions and rejects stale or missing events',()=>{
 const f=fixture(),bind={id:'a',revision:'1'},s={id:'one',engine:'a2a',a2aBinding:bind,a2uiJournal:{version:1,binding:bind,seq:1,entries:[{seq:1,message:create('first')}]}};f.state.current=s;f.ctx.show(s);
 const old=f.ctx.getView(),lease=old.lease,registry=old.registry;assert.equal(old.view.snapshot().surfaces.s.value,'first');
 f.ctx.accept({binding:bind,seq:2,message:{version:'1.0',updateDataModel:{surfaceId:'s',path:'/value',value:'second'}}});assert.equal(old.view.snapshot().surfaces.s.value,'second');
 const b={id:'b',revision:'2'},other={id:'two',engine:'a2a',a2aBinding:b,a2uiJournal:{version:1,binding:b,seq:1,entries:[{seq:1,message:create('other')}]}};f.state.current=other;f.ctx.show(other);assert.throws(()=>registry.snapshot(lease),/租约/);assert.equal(f.ctx.getView().view.snapshot().surfaces.s.value,'other');
 f.ctx.accept({binding:bind,seq:3,message:create('leak')});assert.equal(f.ctx.getView().view.snapshot().surfaces.s.value,'other');assert.match(f.toasts.at(-1),/不同步/);
 other.a2uiJournal={...other.a2uiJournal,seq:2};f.ctx.show(other);assert.equal(f.ctx.getView(),null);assert.match(f.visible.at(-1).text,/不完整/);
});
test('first committed event creates a journal and malformed committed histories fail closed',()=>{
 const f=fixture(),bind={id:'a',revision:'1'};f.state.current={id:'one',engine:'a2a',a2aBinding:bind};f.ctx.accept({binding:bind,seq:1,message:create('fresh')});assert.equal(f.ctx.getView().view.snapshot().surfaces.s.value,'fresh');
 f.ctx.accept({binding:bind,seq:3,message:create('skip')});assert.match(f.toasts.at(-1),/不同步/);assert.equal(f.state.current.a2uiJournal.seq,1);
 f.state.current.a2uiJournal={version:1,binding:bind,seq:2,entries:[{seq:1,message:create('fresh')},{seq:2,message:{version:'1.0',deleteSurface:{surfaceId:'missing'}}}]};f.ctx.show(f.state.current);assert.equal(f.ctx.getView(),null);assert.match(f.visible.at(-1).text,/无法验证/);
});
