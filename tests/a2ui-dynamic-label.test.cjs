'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {_electron:electron}=require('playwright-core');

test('scoped checkbox, slider and tab labels update without resetting controls',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(file)});
  const surface={version:'1.0',createSurface:{surfaceId:'dynamic-labels',dataModel:{items:[{name:'第一项',checked:true,value:25},{name:'第二项',checked:false,value:75}]},components:[
   {id:'root',component:'List',children:{path:'/items',componentId:'row'}},
   {id:'row',component:'Column',children:['edit','check','slider','tabs']},
   {id:'edit',component:'TextField',label:'更改名称',value:{'@path':'name'}},
   {id:'check',component:'CheckBox',label:{'@path':'name'},value:{'@path':'checked'}},
   {id:'slider',component:'Slider',label:{'@path':'name'},value:{'@path':'value'},min:0,max:100},
   {id:'tabs',component:'Tabs',tabs:[{title:{'@path':'name'},child:'first'},{title:'另一个',child:'second'}]},
   {id:'first',component:'Text',text:'第一个面板'},{id:'second',component:'TextField',label:'保留草稿',value:'初始'}
  ]}};
  await page.evaluate(data=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(data)+'\n```'),surface);
  const rows=page.locator('.a2ui-list > .a2ui-column'),first=rows.nth(0),second=rows.nth(1);
  assert.equal(await rows.count(),2);
  await first.getByRole('tab',{name:'另一个'}).click();
  await first.getByLabel('保留草稿').fill('未提交草稿');
  const edit=first.getByLabel('更改名称');
  const payload='<img src=x onerror=window.injected=true>';
  await edit.fill(payload);
  assert.equal(await edit.evaluate(el=>document.activeElement===el),true);
  assert.equal(await first.locator('input[type=checkbox]').isChecked(),true);
  assert.equal(await first.locator('input[type=range]').inputValue(),'25');
  assert.equal(await first.locator('label').nth(1).locator('span').textContent(),payload);
  assert.equal(await first.locator('label').nth(2).locator('span').textContent(),payload);
  assert.equal(await first.getByRole('tab',{name:payload}).count(),1);
  assert.equal(await first.getByRole('tab',{name:'另一个'}).getAttribute('aria-selected'),'true');
  assert.equal(await first.getByLabel('保留草稿').inputValue(),'未提交草稿');
  assert.equal(await second.getByRole('tab',{name:'第二项'}).count(),1);
  assert.equal(await second.locator('input[type=checkbox]').isChecked(),false);
  assert.equal(await second.locator('input[type=range]').inputValue(),'75');
  assert.equal(await page.locator('.a2ui-surface img, .a2ui-surface script').count(),0);
  assert.equal(await page.evaluate(()=>window.injected),undefined);
 }finally{await app.close();}
});

test('rebuilding a dynamic list leaves detached labels unchanged and keeps current focus and values',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js','renderer/message-renderer.js'])await page.addScriptTag({path:path.resolve(file)});
  const surface={version:'1.0',createSurface:{surfaceId:'dynamic-list',dataModel:{selected:['a'],label:'原标签'},components:[
   {id:'root',component:'Column',children:['edit','picker','list']},
   {id:'edit',component:'TextField',label:'标签编辑器',value:{'@path':'/label'}},
   {id:'picker',component:'ChoicePicker',label:'项目',variant:'multipleSelection',value:{'@path':'/selected'},options:[{label:'甲',value:'a'},{label:'乙',value:'b'}]},
   {id:'list',component:'List',children:{path:'/selected',componentId:'row'}},
   {id:'row',component:'Column',children:['check','slider','tabs','draft']},
   {id:'check',component:'CheckBox',label:{'@path':'/label'},value:true},
   {id:'slider',component:'Slider',label:{'@path':'/label'},value:42,min:0,max:100},
   {id:'tabs',component:'Tabs',tabs:[{title:{'@path':'/label'},child:'panel'},{title:'其他',child:'panel'}]},
   {id:'panel',component:'Text',text:'面板'},
   {id:'draft',component:'TextField',label:'独立草稿',value:'初始'}
  ]}};
  await page.evaluate(data=>window.messageRenderer.render(document.querySelector('#out'),'```a2ui\n'+JSON.stringify(data)+'\n```'),surface);
  const list=page.locator('.a2ui-list');
  await page.evaluate(()=>{window.detachedLabels=[];window.detachedLabels.push(document.querySelector('.a2ui-list label span'));});
  await page.getByLabel('乙',{exact:true}).check();
  assert.equal(await list.locator('.a2ui-column').count(),2);
  await page.evaluate(()=>window.detachedLabels.push(document.querySelector('.a2ui-list label span')));
  await page.getByLabel('甲',{exact:true}).uncheck();
  assert.equal(await list.locator('.a2ui-column').count(),1);
  await page.getByLabel('甲',{exact:true}).check();
  assert.equal(await list.locator('.a2ui-column').count(),2);
  const current=list.locator('.a2ui-column').last();
  await current.getByRole('tab',{name:'其他'}).click();
  await current.getByLabel('独立草稿').fill('新项目草稿');
  const editor=page.getByLabel('标签编辑器');
  await editor.fill('最新标签');
  assert.equal(await editor.evaluate(el=>document.activeElement===el),true);
  assert.equal(await current.locator('input[type=checkbox]').isChecked(),true);
  assert.equal(await current.locator('input[type=range]').inputValue(),'42');
  assert.equal(await current.getByLabel('独立草稿').inputValue(),'新项目草稿');
  assert.equal(await current.getByRole('tab',{name:'其他'}).getAttribute('aria-selected'),'true');
  assert.equal(await list.getByRole('tab',{name:'最新标签'}).count(),2);
  assert.deepEqual(await page.evaluate(()=>window.detachedLabels.map(el=>({connected:el.isConnected,text:el.textContent}))),[{connected:false,text:'原标签'},{connected:false,text:'原标签'}]);
 }finally{await app.close();}
});
