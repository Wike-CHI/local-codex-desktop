'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');

function fixture(){
 const elements=new Map(),writes=[],resizes=[],terms=[];let listener,session='one';
 const element=id=>{if(!elements.has(id))elements.set(id,{id,dataset:{},children:[],hidden:false,isConnected:true,addEventListener(type,fn){this[type]=fn;},append(el){this.children.push(el);},remove(){this.isConnected=false;}});return elements.get(id);};
 class Terminal {constructor(){this.cols=80;this.rows=24;this.parser={handlers:{},registerOscHandler:(n,fn)=>{this.parser.handlers[n]=fn;}};this.output='';terms.push(this);}loadAddon(){}open(){}onData(fn){this.input=fn;}write(text){this.output+=text;}clear(){this.output='';}dispose(){this.disposed=true;}}
 class FitAddon{fit(){}}
 const window={Terminal,FitAddon:{FitAddon},localAI:{onTerminalEvent(fn){listener=fn;},writeTerminal:async value=>writes.push(value),resizeTerminal:async value=>resizes.push(value)}};
 const document={getElementById:element,createElement:()=>({hidden:false,isConnected:true,remove(){this.isConnected=false;}})};
 const sandbox={window,document,requestAnimationFrame:fn=>fn(),Promise,Number,String,Map};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/workspace-pty.js'),'utf8'),sandbox);
 window.workspacePty.init({getSession:()=>session});
 return {window,element,terms,writes,resizes,emit:event=>listener(event),change:value=>{session=value;window.workspacePty.refresh();}};
}
test('terminal output is scoped to the session and renderer does not transmit input',async()=>{
 const f=fixture();assert.equal(f.element('workspace-pty-start').dataset.sessionId,'one');
 f.emit({type:'started',sessionId:'one',terminalId:'id1'});
 assert.equal(f.element('workspace-pty-stop').dataset.terminalId,'id1');
 f.emit({type:'data',sessionId:'one',terminalId:'id1',text:'hello'});
 f.emit({type:'data',sessionId:'one',terminalId:'wrong',text:'wrong'});
 f.emit({type:'stopping',sessionId:'one',terminalId:'id1'});assert.equal(f.element('workspace-pty-stop').disabled,true);
 f.emit({type:'error',sessionId:'one',terminalId:'id1',message:'write failed'});assert.equal(f.element('workspace-pty-stop').disabled,true);
 f.emit({type:'stop-failed',sessionId:'one',terminalId:'id1',message:'可重试'});assert.equal(f.element('workspace-pty-stop').disabled,false);
 assert.equal(f.terms[0].output,'hello');assert.equal(f.terms[0].input,undefined);assert.equal(f.writes.length,0);
 assert.equal(f.terms[0].parser.handlers[52]('secret'),true);assert.equal(f.terms[0].parser.handlers[8]('https://example.org'),true);
 f.change('two');f.emit({type:'input-disabled',sessionId:'one',terminalId:'id1'});assert.equal(f.writes.length,0);assert.equal(f.element('workspace-pty-screens').children[0].hidden,true);
 f.change('one');assert.equal(f.element('workspace-pty-status').textContent,'切换会话后输入已禁用，请关闭后重新启动');f.change('two');
 f.emit({type:'exit',sessionId:'one',terminalId:'id1',exitCode:0});f.change('one');assert.match(f.element('workspace-pty-status').textContent,/退出码 0/);
 f.element('workspace-pty-clear').click();assert.equal(f.terms[0].disposed,true);assert.equal(f.element('workspace-pty-start').disabled,false);
});
