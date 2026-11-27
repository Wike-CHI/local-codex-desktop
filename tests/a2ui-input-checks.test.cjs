'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');
test('input checks keep controls editable and block all surface actions until valid',{timeout:60000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const f of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(f)});
  const checks=[{condition:{'@call':'required',args:{value:{'@path':'/required'}}},message:'请补充'}];
  const variants={TextField:{label:'目标',value:{'@path':'/value'}},ChoicePicker:{label:'目标',value:{'@path':'/choice'},options:[{label:'选项',value:'x'}]},CheckBox:{label:'目标',value:{'@path':'/flag'}},Slider:{label:'目标',value:{'@path':'/num'}},DateTimeInput:{label:'目标',value:{'@path':'/date'},enableDate:true}};
  const surface=(type,props)=>({version:'1.0',createSurface:{surfaceId:'s',dataModel:{required:'',value:'init',choice:[],flag:false,num:1,date:'2026-01-01'},components:[{id:'root',component:'Column',children:['edit','target','submit']},{id:'edit',component:'TextField',label:'校验值',value:{'@path':'/required'}},{id:'target',component:type,...props,'@checks':checks},{id:'submit',component:'Button',child:'label',action:{event:{name:'submit'}}},{id:'label',component:'Text',text:'提交'}]}});
  for(const [type,props] of Object.entries(variants)){
   await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),surface(type,props));
   const submit=page.getByRole('button',{name:'提交'}),edit=page.getByLabel('校验值');assert.equal(await submit.isDisabled(),true,type);assert.match(await page.getByRole('status').innerText(),/请补充/);assert.equal(await page.locator('[aria-invalid="true"]').count(),1,type);
   const described=await page.locator('[aria-invalid="true"]').getAttribute('aria-describedby');assert.ok(described,type);assert.equal(await page.locator('[id="'+described+'"]').innerText(),'请补充',type);
   await edit.fill('x');assert.equal(await submit.isEnabled(),true,type);assert.equal(await page.locator('[aria-invalid="false"]').count(),1,type);assert.equal(await page.locator('[aria-invalid="false"]').getAttribute('aria-describedby'),described,'feedback id is stable across updates');
   await edit.fill('');assert.equal(await submit.isDisabled(),true,type);
  }
 }finally{await app.close();}
});
test('repeated list fields have distinct feedback references',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const f of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(f)});
  const s={version:'1.0',createSurface:{surfaceId:'list',dataModel:{ok:false,items:[{name:'a'},{name:'b'}]},components:[{id:'root',component:'List',children:{path:'/items',componentId:'row'}},{id:'row',component:'TextField',label:'名称',value:{'@path':'name'},'@checks':[{condition:{'@path':'/ok'},message:'需要确认'}]}]}};
  await page.evaluate(x=>{const original=document.createElement;document.createElement=function(name,...args){const element=original.call(document,name,...args);if(name==='input')element.setAttribute('aria-describedby','preexisting-description');return element;};try{window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```');}finally{document.createElement=original;}},s);
  const fields=page.getByLabel('名称');assert.equal(await fields.count(),2);const attrs=await fields.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-describedby')));for(const attr of attrs)assert.match(attr,/^preexisting-description a2ui-check-\d+$/);const refs=attrs.map(attr=>attr.split(' ')[1]);assert.equal(new Set(refs).size,2);for(const ref of refs)assert.equal(await page.locator('[id="'+ref+'"]').innerText(),'需要确认');
 }finally{await app.close();}
});
test('server updates invalidate stale field drafts without blocking other surfaces',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const f of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(f)});
  const one={version:'1.0',createSurface:{surfaceId:'one',dataModel:{flag:false},components:[{id:'root',component:'Column',children:['field','send']},{id:'field',component:'CheckBox',label:'确认',value:{'@path':'/flag'},'@checks':[{condition:{'@path':'/flag'}}]},{id:'send',component:'Button',child:'label',action:{event:{name:'one'}}},{id:'label',component:'Text',text:'提交一'}]}};
  const two={version:'1.0',createSurface:{surfaceId:'two',components:[{id:'root',component:'Button',child:'label',action:{event:{name:'two'}}},{id:'label',component:'Text',text:'提交二'}]}};
  await page.evaluate(values=>{const out=document.querySelector('#out');out.replaceChildren();window.ctx=window.messageRenderer.createContext();const node=document.createElement('div');out.append(node);window.messageRenderer.render(node,'```a2ui\n'+values.map(JSON.stringify).join('\n')+'\n```',window.ctx);},[one,two]);
  assert.equal(await page.getByRole('button',{name:'提交一'}).isDisabled(),true);assert.equal(await page.getByRole('button',{name:'提交二'}).isEnabled(),true);await page.getByLabel('确认').check();assert.equal(await page.getByRole('button',{name:'提交一'}).isEnabled(),true);
  await page.evaluate(()=>{const node=document.createElement('div');document.querySelector('#out').append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify({version:'1.0',updateDataModel:{surfaceId:'one',path:'/flag',value:false}})+'\n```',window.ctx);});
  assert.equal(await page.getByRole('button',{name:'提交一'}).isDisabled(),true);assert.equal(await page.getByRole('button',{name:'提交二'}).isEnabled(),true);
 }finally{await app.close();}
});
test('modal may open for correction; inner action remains blocked and orphan checks also count',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const f of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(f)});
  const surface={version:'1.0',createSurface:{surfaceId:'s',dataModel:{value:''},components:[{id:'root',component:'Modal',trigger:'open',content:'body'},{id:'open',component:'Button',child:'openText',action:{event:{name:'open'}}},{id:'openText',component:'Text',text:'打开'},{id:'body',component:'Column',children:['field','submit']},{id:'field',component:'TextField',label:'必填',value:{'@path':'/value'},'@checks':[{condition:{'@call':'required',args:{value:{'@path':'/value'}}}}]},{id:'submit',component:'Button',child:'label',action:{event:{name:'submit'}}},{id:'label',component:'Text',text:'提交'}]}};
  await page.evaluate(x=>{window.actions=[];const out=document.querySelector('#out');out.addEventListener('a2ui-action',e=>window.actions.push(e.detail.name));window.messageRenderer.render(out,'```a2ui\n'+JSON.stringify(x)+'\n```');},surface);
  surface.createSurface.dataModel.openAllowed=false;surface.createSurface.components.find(c=>c.id==='open')['@checks']=[{condition:{'@path':'/openAllowed'}}];
  await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),surface);const trigger=page.getByRole('button',{name:'打开'});assert.equal(await trigger.isDisabled(),true);await trigger.evaluate(el=>{el.dispatchEvent(new MouseEvent('click',{bubbles:true}));el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'}));});assert.equal(await page.getByRole('dialog').count(),0);assert.deepEqual(await page.evaluate(()=>window.actions),[]);
  surface.createSurface.dataModel.openAllowed=true;await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),surface);
  await page.getByRole('button',{name:'打开'}).click();assert.deepEqual(await page.evaluate(()=>window.actions),[]);assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);await page.getByRole('button',{name:'提交'}).evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));assert.deepEqual(await page.evaluate(()=>window.actions),[],'synthetic click cannot bypass field validation');await page.getByLabel('必填').fill('x');assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);await page.getByRole('button',{name:'提交'}).click();assert.deepEqual(await page.evaluate(()=>window.actions),['submit']);
  surface.createSurface.components.push({id:'orphan',component:'TextField',label:'隐藏',value:{'@path':'/missing'},'@checks':[{condition:{'@path':'/missing'}}]});
  await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),surface);await page.getByRole('button',{name:'打开'}).click();await page.getByLabel('必填').fill('x');assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);
  surface.createSurface.components.splice(surface.createSurface.components.findIndex(c=>c.id==='orphan'),1);for(let i=0;i<3;i++)surface.createSurface.components.push({id:'many'+i,component:'TextField',label:'隐藏',value:{'@path':'/value'},'@checks':Array.from({length:50},()=>({condition:{'@path':'/openAllowed'}}))});
  await page.evaluate(x=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(x)+'\n```'),surface);assert.match(await page.getByRole('status').first().innerText(),/校验尚未执行/);
 }finally{await app.close();}
});
