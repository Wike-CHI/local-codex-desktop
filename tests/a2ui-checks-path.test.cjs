'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');
test('strict boolean path checks update and reject unsupported rules without losing input',{timeout:45000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(file)});
  const make=(rules,extra=[])=>({version:'1.0',createSurface:{surfaceId:'s',dataModel:{ok:false,other:'initial'},components:[{id:'root',component:'Column',children:['toggle','field','submit']},{id:'toggle',component:'CheckBox',label:'允许',value:{'@path':'/ok'}},{id:'field',component:'TextField',label:'草稿',value:{'@path':'/other'}},{id:'submit',component:'Button',child:'label',action:{event:{name:'submit'}},'@checks':rules},{id:'label',component:'Text',text:'提交'},...extra]}});
  await page.evaluate(x=>{window.actions=[];const el=document.querySelector('#out');el.addEventListener('a2ui-action',e=>window.actions.push(e.detail.name));window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify(x)+'\n```');},make([{condition:{'@path':'/ok'},message:'请先允许'}]));
  const button=page.getByRole('button',{name:'提交'}),check=page.getByLabel('允许'),field=page.getByLabel('草稿');
  assert.equal(await button.isDisabled(),true);assert.equal(await button.getAttribute('title'),'请先允许');
  await field.fill('保留草稿');await check.check();assert.equal(await button.isEnabled(),true);await button.click();
  await check.uncheck();assert.equal(await button.isDisabled(),true);await button.evaluate(b=>b.dispatchEvent(new MouseEvent('click',{bubbles:true})));assert.deepEqual(await page.evaluate(()=>window.actions),['submit']);assert.equal(await field.inputValue(),'保留草稿');
  for(const condition of [{'@path':'relative'},{'@path':'/'},{'@path':'/a~2b'},{'@path':'/__proto__/x'},{'@path':'/ok',extra:true},{'@call':'required'}]){
   await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),make([{condition}]));
   assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,JSON.stringify(condition));assert.match(await page.getByRole('status').innerText(),/校验尚未执行/);
  }
  for(const value of [null,'true',1,{},[]]){
   const surface=make([{condition:{'@path':'/ok'}}]);surface.createSurface.dataModel.ok=value;
   await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),surface);assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);
  }
  const unsupported=make([{condition:{'@path':'/ok'}}],[{id:'otherCheck',component:'Text',text:'x','@checks':[{condition:{'@path':'/ok'}}]}]);unsupported.createSurface.dataModel.ok=true;
  await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),unsupported);assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);
  await page.evaluate(x=>{const out=document.querySelector('#out');out.replaceChildren();window.ctx=window.messageRenderer.createContext();const node=document.createElement('div');out.append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify(x)+'\n```',window.ctx);},make([{condition:{'@path':'/ok'}}]));
  await page.getByLabel('允许').check();assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  await page.evaluate(()=>{const node=document.createElement('div');document.querySelector('#out').append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify({version:'1.0',updateDataModel:{surfaceId:'s',path:'/ok',value:false}})+'\n```',window.ctx);});
  assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'server false must not be overridden by stale dirty true');
 }finally{await app.close();}
});
