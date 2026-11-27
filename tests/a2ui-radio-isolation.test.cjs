'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');

test('radio pickers are independent across colliding surface ids, scoped lists and render instances',{timeout:30000},async()=>{
 const env={};for(const key of ['SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')],env});
 try{
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(file)});
  const surface=(id,child,label)=>({version:'1.0',createSurface:{surfaceId:id,dataModel:{selection:[]},components:[{id:'root',component:'Column',children:[child]},{id:child,component:'ChoicePicker',label,value:{'@path':'/selection'},options:[{label:'One',value:'one'},{label:'Two',value:'two'}]}]}});
  const list={version:'1.0',createSurface:{surfaceId:'scoped',dataModel:{rows:[{selection:[]},{selection:[]}]},components:[{id:'root',component:'List',children:{path:'/rows',componentId:'choice'}},{id:'choice',component:'ChoicePicker',label:'Scoped',value:{'@path':'selection'},options:[{label:'One',value:'one'},{label:'Two',value:'two'}]}]}};
  await page.evaluate(({first,second,list})=>{const a=document.querySelector('#out');const b=document.createElement('div');b.id='other';document.body.append(b);const block=x=>'```a2ui\n'+x.map(JSON.stringify).join('\n')+'\n```';window.messageRenderer.render(a,block([first,second,list]));window.messageRenderer.render(b,block([first]));},{first:surface('a-b','c','First'),second:surface('a','b-c','Second'),list});
  const first=page.locator('#out').getByRole('group',{name:'First'}),second=page.getByRole('group',{name:'Second'}),other=page.locator('#other').getByRole('group',{name:'First'}),scoped=page.getByRole('group',{name:'Scoped'});
  await first.getByLabel('One').check();await second.getByLabel('Two').check();await other.getByLabel('Two').check();await scoped.nth(0).getByLabel('One').check();await scoped.nth(1).getByLabel('Two').check();
  for(const item of [first.getByLabel('One'),second.getByLabel('Two'),other.getByLabel('Two'),scoped.nth(0).getByLabel('One'),scoped.nth(1).getByLabel('Two')])assert.equal(await item.isChecked(),true);
  await first.getByLabel('Two').check();assert.equal(await first.getByLabel('One').isChecked(),false);assert.equal(await second.getByLabel('Two').isChecked(),true);
 }finally{await app.close();}
});
