'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');
test('required presence semantics and composition fail closed for unsupported expressions',{timeout:60000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();for(const f of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(f)});
  const required=value=>({'@call':'required',args:{value}}),ref={'@path':'/value'};
  const surface=(condition,data)=>({version:'1.0',createSurface:{surfaceId:'s',dataModel:data,components:[{id:'root',component:'Column',children:['field','button']},{id:'field',component:'TextField',label:'内容',value:ref},{id:'button',component:'Button',child:'label',action:{event:{name:'send'}},'@checks':[{condition}]},{id:'label',component:'Text',text:'提交'}]}});
  const render=async x=>page.evaluate(v=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(v)+'\n```'),x);
  const cases=[[null,false],['',false],[[],false],[false,true],[0,true],[{},true],[' ',true],['x',true],[[0],true]];
  for(const [value,passes] of cases){await render(surface(required(ref),{value}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),passes,JSON.stringify(value));await render(surface(required(value),{}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),passes,'literal '+JSON.stringify(value));}
  await render(surface(required(ref),{}));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'missing path');
  await render(surface(required(ref),{value:{'@call':'data-not-expression'}}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true,'model data is a plain present object');
  const and={'@call':'and',args:{values:[true,required(ref)]}};await render(surface(and,{value:false}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  const not={'@call':'not',args:{value:required(ref)}};await render(surface(not,{value:''}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  await render(surface(not,{}));assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true,'missing data is false for required, therefore not(required) is true');
  const invalid=[{'@call':'required',args:{}},{'@call':'required',args:{value:ref,extra:true}},required({'@call':'evil',args:{}}),required({'nested':{'@path':'/missing'}}),required({'@path':'/x~2bad'}),{'@call':'or',args:{values:[true,required({'@call':'evil'})]}}];
  for(const value of invalid){await render(surface(value,{value:'yes'}));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,JSON.stringify(value));}
  await page.evaluate(x=>{const out=document.querySelector('#out');out.replaceChildren();window.ctx=window.messageRenderer.createContext();const node=document.createElement('div');out.append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify(x)+'\n```',window.ctx);},surface(required(ref),{value:''}));
  await page.getByLabel('内容').fill('draft');assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  await page.evaluate(()=>{const node=document.createElement('div');document.querySelector('#out').append(node);window.messageRenderer.render(node,'```a2ui\n'+JSON.stringify({version:'1.0',updateDataModel:{surfaceId:'s',path:'/value',value:''}})+'\n```',window.ctx);});assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true,'server empty cannot be masked by stale dirty draft');
 }finally{await app.close();}
});
