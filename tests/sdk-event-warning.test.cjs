'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {_electron:electron}=require('playwright-core');

test('only known model metadata fallback is shown as a notice',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();
  await page.addScriptTag({path:path.resolve('renderer/sdk-events.js')});
  const messages=await page.evaluate(()=>{
   const view=window.sdkEventView.create(document.querySelector('#out'));
   const warning='Model metadata for `deepseek-flash` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.';
   view.upsert({id:'notice',kind:'error',phase:'completed',text:warning});
   view.upsert({id:'real',kind:'error',phase:'completed',text:'Connection failed'});
   view.upsert({id:'explicit',kind:'error',phase:'completed',status:'failed',text:warning});
   view.upsert({id:'unsafe',kind:'error',phase:'completed',text:'<img src=x onerror=alert(1)>'});
   return [...document.querySelectorAll('.sdk-event')].map(row=>({title:row.querySelector('strong').textContent,body:row.querySelector('span').textContent,images:row.querySelectorAll('img').length}));
  });
  assert.equal(messages[0].title,'模型元数据 · 提示');
  assert.match(messages[0].body,/deepseek-flash/);
  assert.equal(messages[1].title,'代理错误 · 失败');
  assert.equal(messages[2].title,'代理错误 · 失败');
  assert.equal(messages[3].title,'代理错误 · 失败');
  assert.equal(messages[3].body,'<img src=x onerror=alert(1)>');
  assert.equal(messages[3].images,0);
 }finally{await app.close();}
});
