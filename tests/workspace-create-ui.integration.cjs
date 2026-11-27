'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');const {_electron:electron}=require('playwright-core');
test('Electron creates workspace files and directories without overwriting or escaping',{timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.create-ui-')),data=path.join(root,'profile'),workspace=path.join(root,'project'),outside=path.join(root,'outside');fs.mkdirSync(data);fs.mkdirSync(workspace);fs.mkdirSync(outside);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({workspace,workspaceExplicit:true,baseUrl:'http://127.0.0.1:1235/v1',model:'mock',mode:'local',sandbox:'read-only'}));let app;
 try{
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${data}`]});const page=await app.firstWindow();page.setDefaultTimeout(15000);
  await page.waitForFunction(()=>document.querySelector('#workspace-label').textContent==='project');await page.click('#files-open');await page.waitForFunction(()=>document.querySelector('#file-location').textContent.endsWith('project'));
  await page.click('#files-create-file');await page.fill('#create-entry-name','hello.js');await page.locator('.create-entry-dialog button[value="create"]').click();await page.waitForSelector('#editor-text:not(.hidden)',{state:'visible'});
  const target=path.join(workspace,'hello.js');assert.equal(fs.readFileSync(target,'utf8'),'');await page.fill('#editor-text','saved content');await page.click('#editor-save');await page.waitForFunction(()=>document.querySelector('#editor-status').textContent.includes('已保存'));assert.equal(fs.readFileSync(target,'utf8'),'saved content');
  await page.click('#files-create-directory');await page.fill('#create-entry-name','src');await page.locator('.create-entry-dialog button[value="create"]').click();await page.getByRole('button',{name:'▸ src',exact:true}).waitFor();assert.equal(fs.statSync(path.join(workspace,'src')).isDirectory(),true);
  await page.click('#files-create-file');await page.fill('#create-entry-name','hello.js');await page.locator('.create-entry-dialog button[value="create"]').click();await page.waitForFunction(()=>document.querySelector('#file-error').textContent.includes('已存在'));assert.equal(fs.readFileSync(target,'utf8'),'saved content');
  const denied=await page.evaluate(async p=>{try{await window.localAI.createWorkspaceEntry(p,'escape','file');return false;}catch{return true;}},outside);assert.equal(denied,true);assert.equal(fs.existsSync(path.join(outside,'escape')),false);
  const link=path.join(workspace,'outside-link');try{fs.symlinkSync(outside,link,'junction');const linkDenied=await page.evaluate(async p=>{try{await window.localAI.createWorkspaceEntry(p,'escape','file');return false;}catch{return true;}},link);assert.equal(linkDenied,true);assert.equal(fs.existsSync(path.join(outside,'escape')),false);}catch(error){if(!['EPERM','EACCES'].includes(error.code))throw error;}
 }finally{if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{});}try{fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{}}
});
