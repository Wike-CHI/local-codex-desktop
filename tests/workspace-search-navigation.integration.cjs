'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {_electron:electron}=require('playwright-core');
test('search locations highlight and place the caret at the selected UTF-16 column with CRLF',{timeout:30000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-search-navigation-'));
 const env={};for(const key of ['SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','PATH'])if(typeof process.env[key]==='string')env[key]=process.env[key];
 for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key],{recursive:true});}
 let app;
 try {
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs'),`--user-data-dir=${path.join(root,'profile')}`],env});
  const page=await app.firstWindow();
  await page.setContent('<pre id="file-preview-content"></pre><button id="editor-edit">Edit</button><button id="editor-save">Save</button><button id="editor-cancel">Cancel</button><span id="editor-status"></span><div id="editor-input"><pre id="editor-gutter"></pre><textarea id="editor-text"></textarea></div>');
  await page.addScriptTag({path:path.resolve('renderer/workspace-editor.js')});
  await page.evaluate(()=>window.workspaceEditor.open({path:'file',content:'one\r\n😀 foo foo',revision:'x'},'session',{line:2,column:8,length:3}));
  assert.equal(await page.locator('mark.editor-search-line').textContent(),'foo');
  assert.equal(await page.locator('#file-preview-content').textContent(),'one\r\n😀 foo foo');
  assert.equal(await page.locator('#editor-status').textContent(),'第 2 行，第 8 列');
  await page.click('#editor-edit');
  assert.equal(await page.locator('#editor-text').evaluate(e=>e.selectionStart),11);
  await page.evaluate(()=>window.workspaceEditor.open({path:'file',content:'one\r\n😀 foo foo',revision:'x'},'session',{line:2,column:4,length:3}));
  assert.equal(await page.locator('mark.editor-search-line').textContent(),'foo');
  await page.click('#editor-edit');
  assert.equal(await page.locator('#editor-text').evaluate(e=>e.selectionStart),7);
  await page.evaluate(()=>window.workspaceEditor.open({path:'bom',content:'\ufeffabc\r\nabc',revision:'x'},'session',{line:1,column:2,displayColumn:1,length:3}));
  assert.equal(await page.locator('mark.editor-search-line').textContent(),'abc');
  assert.equal(await page.locator('#editor-status').textContent(),'第 1 行，第 1 列');
  await page.click('#editor-edit');
  assert.equal(await page.locator('#editor-text').evaluate(e=>e.selectionStart),1);
  await page.evaluate(()=>window.workspaceEditor.open({path:'bom',content:'\ufeffabc\r\nabc',revision:'x'},'session',{line:2,column:1,length:3}));
  assert.equal(await page.locator('mark.editor-search-line').textContent(),'abc');
  await page.click('#editor-edit');
  assert.equal(await page.locator('#editor-text').evaluate(e=>e.selectionStart),5);
 } finally {if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{});}const resolved=path.resolve(root),parent=path.resolve(os.tmpdir());if(path.dirname(resolved)!==parent||!path.basename(resolved).startsWith('workspace-search-navigation-'))throw Error('unexpected test cleanup path');fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
