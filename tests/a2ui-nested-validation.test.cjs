'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');

test('nested validation results use valid, reject unknown branches, and react to model updates',{timeout:45000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js']) await page.addScriptTag({path:path.resolve(file)});
  const bind=p=>({'@path':p}),call=(name,args)=>({'@call':name,args});
  const create=(expr,value)=>({version:'1.0',createSurface:{surfaceId:'nested',dataModel:{v:value},components:[{id:'root',component:'Column',children:['button']},{id:'button',component:'Button',child:'label',action:{event:{name:'go'}},'@checks':[{condition:expr,message:'未通过'}]},{id:'label',component:'Text',text:'提交'}]}});
  const render=async x=>page.evaluate(msg=>{const root=document.querySelector('#out');root.replaceChildren();window.context=window.messageRenderer.createContext();window.actions=[];root.addEventListener('a2ui-action',e=>window.actions.push(e.detail.name),{once:true});const el=document.createElement('div');root.append(el);window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify(msg)+'\n```',window.context);},x);
  const and=call('and',{values:[true,bind('/v')]});
  await render(create(and,{valid:true,severity:'warning',message:'仅提示'}));
  let button=page.getByRole('button',{name:'提交'});assert.equal(await button.isEnabled(),true);
  await page.evaluate(()=>{const el=document.createElement('div');document.querySelector('#out').append(el);window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify({version:'1.0',updateDataModel:{surfaceId:'nested',path:'/v',value:{valid:false,severity:'warning'}}})+'\n```',window.context);});
  assert.equal(await button.isDisabled(),true,'warning inside and resolves to false, not nonblocking warning');
  await button.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));assert.deepEqual(await page.evaluate(()=>window.actions),[]);
  await render(create(call('not',{value:bind('/v')}),{valid:false,severity:'info'}));button=page.getByRole('button',{name:'提交'});assert.equal(await button.isEnabled(),true);
  for(const bad of [{valid:'true'},{valid:true,severity:'unexpected'},{valid:true,message:12},{other:true},null,[],3]){
   await render(create(call('or',{values:[true,bind('/v')]}),bad));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,JSON.stringify(bad));
   await render(create(call('not',{value:bind('/v')}),bad));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,JSON.stringify(bad));
  }
  await render(create(call('or',{values:[true,bind('/v')]}),{valid:true,metadata:{extra:'allowed'}}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  const data=create(call('and',{values:[true,bind('/v')]}),{valid:true});
  await page.evaluate(msg=>{const root=document.querySelector('#out');root.replaceChildren();const dirty=new Map([['nested',new Map([[1,new Map([['/v',{valid:false,severity:'info'}]])]])]]);const ctx=window.messageRenderer.createContext(dirty);window.messageRenderer.render(root,'```a2ui\n'+JSON.stringify(msg)+'\n```',ctx);},data);
  assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'dirty false must not be masked by raw true');
  data.createSurface.dataModel.v={valid:false};
  await page.evaluate(msg=>{const root=document.querySelector('#out');root.replaceChildren();const dirty=new Map([['nested',new Map([[1,new Map([['/v',{valid:true}]])]])]]);const ctx=window.messageRenderer.createContext(dirty);window.messageRenderer.render(root,'```a2ui\n'+JSON.stringify(msg)+'\n```',ctx);},data);
  assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'raw false must not be masked by dirty true');
 }finally{await app.close();}
});

test('nested field checks preserve independent surfaces and modal remediation',{timeout:45000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js']) await page.addScriptTag({path:path.resolve(file)});
  const bind=p=>({'@path':p}),call=(name,args)=>({'@call':name,args});
  const first={version:'1.0',createSurface:{surfaceId:'first',dataModel:{v:{valid:false,severity:'warning'},draft:'original'},components:[
   {id:'root',component:'Column',children:['draft','modal']},
   {id:'draft',component:'TextField',label:'草稿一',value:bind('/draft'),'@checks':[{condition:call('and',{values:[true,bind('/v')]}),message:'字段未通过'}]},
   {id:'modal',component:'Modal',trigger:'open',content:'inner'},
   {id:'open',component:'Button',child:'openLabel',action:{event:{name:'open-action'}},'@checks':[{condition:call('not',{value:false})}]},
   {id:'openLabel',component:'Text',text:'打开'},
   {id:'inner',component:'Button',child:'innerLabel',action:{event:{name:'inner-action'}}},
   {id:'innerLabel',component:'Text',text:'模态提交'}
  ]}};
  const second={version:'1.0',createSurface:{surfaceId:'second',dataModel:{v:{valid:true,severity:'error'},draft:'second'},components:[
   {id:'root',component:'Column',children:['draft','send']},
   {id:'draft',component:'TextField',label:'草稿二',value:bind('/draft')},
   {id:'send',component:'Button',child:'sendLabel',action:{event:{name:'second-action'}},'@checks':[{condition:call('and',{values:[true,bind('/v')]})}]},
   {id:'sendLabel',component:'Text',text:'另一界面提交'}
  ]}};
  await page.evaluate(msg=>{const root=document.querySelector('#out');window.context=window.messageRenderer.createContext();window.actions=[];root.addEventListener('a2ui-action',e=>window.actions.push(e.detail.name));const el=document.createElement('div');root.append(el);window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify(msg)+'\n```',window.context);},first);
  await page.evaluate(msg=>{const el=document.createElement('div');document.querySelector('#out').append(el);window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify(msg)+'\n```',window.context);},second);
  const a=page.getByLabel('草稿一'),b=page.getByLabel('草稿二');await a.fill('保留一');await b.fill('保留二');
  assert.equal(await a.getAttribute('aria-invalid'),'true','warning-false in combinator becomes blocking false');
  assert.equal(await page.getByRole('button',{name:'另一界面提交'}).isEnabled(),true,'other surface remains independent');
  await page.getByRole('button',{name:'打开'}).click();assert.deepEqual(await page.evaluate(()=>window.actions),[],'modal trigger opens without dispatching action');
  const inner=page.getByRole('button',{name:'模态提交'});assert.equal(await inner.isDisabled(),true);
  await inner.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));assert.deepEqual(await page.evaluate(()=>window.actions),[]);
  await page.evaluate(()=>{const el=document.createElement('div');document.querySelector('#out').append(el);window.messageRenderer.render(el,'```a2ui\n'+JSON.stringify({version:'1.0',updateDataModel:{surfaceId:'first',path:'/v',value:{valid:true,severity:'warning'}}})+'\n```',window.context);});
  assert.equal(await page.getByLabel('草稿一').inputValue(),'保留一');assert.equal(await page.getByLabel('草稿二').inputValue(),'保留二');
  assert.equal(await page.getByLabel('草稿一').getAttribute('aria-invalid'),'false');assert.equal(await page.getByRole('button',{name:'另一界面提交'}).isEnabled(),true);
  await page.getByRole('button',{name:'打开'}).click();
  const updated=page.getByRole('button',{name:'模态提交'});assert.equal(await updated.isEnabled(),true);await updated.click();assert.deepEqual(await page.evaluate(()=>window.actions),['inner-action']);
 }finally{await app.close();}
});
