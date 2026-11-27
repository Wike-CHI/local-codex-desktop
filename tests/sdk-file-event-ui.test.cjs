'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {_electron:electron}=require('playwright-core');
test('file change summary is plain text, never a link or HTML',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();await page.addScriptTag({path:path.resolve('renderer/sdk-events.js')});
  const result=await page.evaluate(()=>{const view=window.sdkEventView.create(document.querySelector('#out'));view.upsert({id:'file',kind:'file_change',phase:'completed',text:'2 项文件变更\n修改 · <img src=x onerror=alert(1)>\n删除 · ../demo'});const row=document.querySelector('.sdk-event');return {text:row.textContent,images:row.querySelectorAll('img').length,links:row.querySelectorAll('a').length};});
  assert.match(result.text,/修改 · <img/);assert.match(result.text,/删除 · \.\.\/demo/);assert.equal(result.images,0);assert.equal(result.links,0);
 }finally{await app.close();}
});
