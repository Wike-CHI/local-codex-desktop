'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {_electron:electron}=require('playwright-core');
test('offline editor highlighting preserves source, input and safe fallback under application CSP',{timeout:45000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'editor-highlight-'));let app;
 try{
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${root}`]});
  const page=await app.firstWindow();page.setDefaultTimeout(6000);await page.waitForFunction(()=>!!window.workspaceEditor,{},{timeout:6000,polling:100});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.evaluate(()=>{document.querySelector('#file-panel').classList.remove('hidden');document.querySelector('#file-preview').classList.remove('hidden');});
  for(const [file,content] of [['main.js','const x = "<img src=x onerror=alert(1)>";'],['main.ts','const x: number = 42;'],['main.py','def greet(name):\n    return "Hi " + name']]){
   await page.evaluate(({file,content})=>window.workspaceEditor.open({path:file,content,revision:'x'},'session'),{file,content});await page.click('#editor-edit');
   assert.equal(await page.locator('#editor-text').inputValue(),content);
   assert.ok(await page.locator('#editor-highlight .token').count()>0,`${file} missing highlighted tokens`);
   assert.equal(await page.locator('#editor-highlight img').count(),0);assert.equal(await page.evaluate(()=>window.pwned),undefined);
   assert.equal(await page.locator('#editor-code').evaluate(e=>e.classList.contains('syntax-active')),true);
  }
  await page.locator('#editor-text').fill('x'.repeat(24001));await page.waitForFunction(()=>!document.querySelector('#editor-code').classList.contains('syntax-active'));
  assert.equal((await page.locator('#editor-text').inputValue()).length,24001);
  await page.locator('#editor-text').fill('print("你好")');await page.waitForFunction(()=>document.querySelector('#editor-code').classList.contains('syntax-active'));
  await page.locator('#editor-text').fill(Array.from({length:200},(_,i)=>`print(${i})`).join('\n'));await page.waitForFunction(()=>document.querySelector('#editor-highlight .token'));
  const alignment=await page.locator('#editor-text').evaluate(e=>{e.scrollTop=1000;e.dispatchEvent(new Event('scroll'));const p=document.querySelector('#editor-highlight');const a=getComputedStyle(e),b=getComputedStyle(p);return {inputScroll:e.scrollTop,highlightScroll:p.scrollTop,inputLine:a.lineHeight,highlightLine:b.lineHeight,inputFont:a.fontFamily,highlightFont:b.fontFamily};});
  assert.equal(alignment.highlightScroll,alignment.inputScroll);assert.equal(alignment.inputLine,alignment.highlightLine);assert.equal(alignment.inputFont,alignment.highlightFont);
  await page.locator('#editor-text').evaluate(e=>e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));assert.equal(await page.locator('#editor-code').evaluate(e=>e.classList.contains('syntax-active')),false);
  await page.locator('#editor-text').evaluate(e=>e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));await page.waitForFunction(()=>document.querySelector('#editor-code').classList.contains('syntax-active'));
  assert.deepEqual(errors,[]);
 }finally{if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{});}fs.rmSync(root,{recursive:true,force:true});}
});
