'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {_electron:electron}=require('playwright-core');
test('editor line numbers, shortcuts, undo and CRLF preservation',{timeout:30000},async()=>{
 const app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs')]});
 try{
  const page=await app.firstWindow();page.setDefaultTimeout(5000);await page.setContent('<div id="file-preview-content"></div><button id="editor-edit">Edit</button><button id="editor-save">Save</button><button id="editor-cancel">Cancel</button><span id="editor-status"></span><div id="editor-input"><pre id="editor-gutter"></pre><textarea id="editor-text"></textarea></div>');
  await page.evaluate(()=>{window.localAI={saveWorkspaceFile:async(path,content,revision)=>{window.saved=content;return {path,content,revision}}};});
  await page.addScriptTag({path:path.resolve('renderer/workspace-editor.js')});
  await page.evaluate(()=>window.workspaceEditor.open({path:'file',content:'one\r\ntwo\r\nthree',revision:'x'},'session',{line:2}));await page.click('#editor-edit');
  assert.equal(await page.locator('#editor-text').evaluate(e=>e.selectionStart),4);
  await page.waitForFunction(()=>document.querySelector('#editor-gutter').textContent==='1\n2\n3');
  await page.locator('#editor-text').press('Tab');assert.equal(await page.locator('#editor-text').inputValue(),'one\n  two\nthree');
  await page.locator('#editor-text').press('Control+z');assert.equal(await page.locator('#editor-text').inputValue(),'one\ntwo\nthree');
  await page.locator('#editor-text').press('Tab');await page.locator('#editor-text').press('Control+s');
  await page.waitForFunction(()=>window.saved!==undefined);assert.equal(await page.evaluate(()=>window.saved),'one\r\n  two\r\nthree');
  await page.evaluate(()=>window.workspaceEditor.open({path:'file',content:'a\nb',revision:'x'},'session'));await page.click('#editor-edit');
  await page.locator('#editor-text').evaluate(e=>e.setSelectionRange(0,2));await page.locator('#editor-text').press('Tab');assert.equal(await page.locator('#editor-text').inputValue(),'  a\nb');
  assert.deepEqual(await page.locator('#editor-text').evaluate(e=>[e.selectionStart,e.selectionEnd]),[0,4]);await page.locator('#editor-text').press('Shift+Tab');assert.equal(await page.locator('#editor-text').inputValue(),'a\nb');
  assert.deepEqual(await page.locator('#editor-text').evaluate(e=>[e.selectionStart,e.selectionEnd]),[0,2]);
  await page.evaluate(()=>window.workspaceEditor.open({path:'file',content:'a\r\nb\nc\rd',revision:'x'},'session'));await page.click('#editor-edit');await page.locator('#editor-text').fill('a\nchanged\nc\nd');await page.locator('#editor-text').press('Control+s');await page.waitForFunction(()=>window.saved==='a\r\nchanged\nc\rd');
  await page.evaluate(()=>window.workspaceEditor.open({path:'file',content:'a\r\nb\nc',revision:'x'},'session'));await page.click('#editor-edit');await page.locator('#editor-text').fill('changed\nmore');await page.locator('#editor-text').press('Control+s');assert.match(await page.locator('#editor-status').textContent(),/混合换行/);assert.equal(await page.evaluate(()=>window.saved),'a\r\nchanged\nc\rd');
  await page.getByLabel('选择保存时的换行格式').selectOption('crlf');await page.locator('#editor-text').press('Control+s');await page.waitForFunction(()=>window.saved==='changed\r\nmore');
  for(const [original,edited,ending,expected] of [['a\rb\nc','a\n\nc','lf','a\n\nc'],['\rb\nc','\n\nc','crlf','\r\n\r\nc'],['a\rb\n','a\n\n','cr','a\r\r']]){await page.evaluate(content=>window.workspaceEditor.open({path:'file',content,revision:'x'},'session'),original);await page.click('#editor-edit');await page.locator('#editor-text').fill(edited);const previous=await page.evaluate(()=>window.saved);await page.locator('#editor-text').press('Control+s');assert.match(await page.locator('#editor-status').textContent(),/混合换行/);assert.equal(await page.evaluate(()=>window.saved),previous);assert.equal(await page.locator('#editor-text').inputValue(),edited);await page.getByLabel('选择保存时的换行格式').selectOption(ending);await page.locator('#editor-text').press('Control+s');await page.waitForFunction(value=>window.saved===value,expected);}
  await page.evaluate(()=>{window.workspaceEditor.open({path:'file',content:'a\r\nb\nc',revision:'old'},'session');window.localAI.saveWorkspaceFile=async()=>{throw Error('文件已被外部修改')};});await page.click('#editor-edit');await page.locator('#editor-text').fill('new\nlines');await page.locator('#editor-text').press('Control+s');assert.equal(await page.getByLabel('选择保存时的换行格式').inputValue(),'');await page.getByLabel('选择保存时的换行格式').selectOption('lf');await page.locator('#editor-text').press('Control+s');assert.match(await page.locator('#editor-status').textContent(),/外部修改/);assert.equal(await page.locator('#editor-text').inputValue(),'new\nlines');
 }finally{await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{});}
});
