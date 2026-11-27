'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');
test('bounded boolean combinators validate all branches and update without losing drafts',{timeout:45000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(file)});
  const binding=p=>({'@path':p}),call=(name,args)=>({'@call':name,args});
  const surface=(condition,data={a:false,b:false})=>({version:'1.0',createSurface:{surfaceId:'s',dataModel:{...data,draft:'initial'},components:[{id:'root',component:'Column',children:['a','b','field','send']},{id:'a',component:'CheckBox',label:'甲',value:binding('/a')},{id:'b',component:'CheckBox',label:'乙',value:binding('/b')},{id:'field',component:'TextField',label:'草稿',value:binding('/draft')},{id:'send',component:'Button',child:'label',action:{event:{name:'send'}},'@checks':[{condition,message:'不满足条件'}]},{id:'label',component:'Text',text:'提交'}]}});
  const render=async value=>page.evaluate(x=>{const root=document.querySelector('#out');window.messageRenderer.render(root,'```a2ui\n'+JSON.stringify(x)+'\n```');},value);
  await page.evaluate(()=>{window.actions=[];document.querySelector('#out').addEventListener('a2ui-action',e=>window.actions.push(e.detail.name));});
  const expr=call('and',{values:[binding('/a'),call('not',{value:binding('/b')}),call('or',{values:[false,true]})]});
  await render(surface(expr));const send=page.getByRole('button',{name:'提交'}),a=page.getByLabel('甲'),b=page.getByLabel('乙'),draft=page.getByLabel('草稿');assert.equal(await send.isDisabled(),true);await draft.fill('未提交');await a.check();assert.equal(await send.isEnabled(),true);await send.click();await b.check();assert.equal(await send.isDisabled(),true);await send.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));assert.deepEqual(await page.evaluate(()=>window.actions),['send']);assert.equal(await draft.inputValue(),'未提交');
  const bad=[call('or',{values:[true,call('unsupported',{value:false})]}),call('not',{value:call('unsupported',{})}),call('or',{values:[true,binding('/missing')]}),call('not',{value:binding('/missing')}),call('and',{values:[true]}),call('and',{values:[true,false],other:1}),call('not',{value:0}),call('not',{value:binding('/a~2b')})];
  for(const expr of bad){await render(surface(expr));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,JSON.stringify(expr));}
  let deep=true;for(let i=0;i<10;i++)deep=call('not',{value:deep});await render(surface(deep));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);
  const oversized=call('and',{values:Array.from({length:3},()=>call('and',{values:Array(22).fill(true)}))});await render(surface(oversized));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'over-budget expression remains blocked');
  await render(surface(call('or',{values:[true,binding('/a')]}),{a:'true',b:false}));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'nonboolean branch cannot be masked by OR');
  await page.evaluate(x=>{const out=document.querySelector('#out');out.replaceChildren();window.ctx=window.messageRenderer.createContext();const node=document.createElement('div');out.append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify(x)+'\n```',window.ctx);},surface(call('or',{values:[binding('/a'),binding('/b')]})));
  await page.getByLabel('甲').check();assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  await page.evaluate(()=>{const node=document.createElement('div');document.querySelector('#out').append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify({version:'1.0',updateDataModel:{surfaceId:'s',path:'/a',value:false}})+'\n```',window.ctx);});
  assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'stale dirty true cannot override new server false');
 }finally{await app.close();}
});

test('modal trigger and inner buttons enforce combinators without dispatching trigger action',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(file)});
  const msg={version:'1.0',createSurface:{surfaceId:'modal',dataModel:{allow:false,openAllowed:false},components:[
   {id:'root',component:'Column',children:['allow','openAllowed','modal']},{id:'allow',component:'CheckBox',label:'允许内部',value:{'@path':'/allow'}},{id:'openAllowed',component:'CheckBox',label:'允许打开',value:{'@path':'/openAllowed'}},
   {id:'modal',component:'Modal',trigger:'open',content:'inside'},{id:'open',component:'Button',child:'openText',action:{event:{name:'triggerAction'}},'@checks':[{condition:{'@call':'and',args:{values:[true,{'@path':'/openAllowed'}]}}}]},{id:'openText',component:'Text',text:'打开'},
   {id:'inside',component:'Button',child:'insideText',action:{event:{name:'innerAction'}},'@checks':[{condition:{'@call':'or',args:{values:[{'@path':'/allow'},false]}}}]},{id:'insideText',component:'Text',text:'内部操作'}
  ]}};
  await page.evaluate(x=>{window.actions=[];const el=document.querySelector('#out');el.addEventListener('a2ui-action',e=>window.actions.push(e.detail.name));window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify(x)+'\n```');},msg);
  const open=page.getByRole('button',{name:'打开'});assert.equal(await open.isDisabled(),true);await page.getByLabel('允许打开').check();assert.equal(await open.isEnabled(),true);await open.click({timeout:2000});assert.equal(await page.getByRole('dialog').isVisible(),true);assert.equal(await page.getByRole('button',{name:'内部操作'}).isDisabled(),true);assert.deepEqual(await page.evaluate(()=>window.actions),[]);
  await page.getByRole('button',{name:'关闭'}).click();await page.getByLabel('允许内部').check();await open.click();await page.getByRole('button',{name:'内部操作'}).click();assert.deepEqual(await page.evaluate(()=>window.actions),['innerAction']);
 }finally{await app.close();}
});
