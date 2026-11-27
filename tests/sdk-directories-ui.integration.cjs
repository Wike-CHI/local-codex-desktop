'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {_electron:electron}=require('playwright-core');

test('directory picker grants the chosen canonical target, not a later junction target', {timeout:60000}, async t=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.sdk-directories-ui-'));
 const data=path.join(root,'data'),workspace=path.join(root,'workspace'),one=path.join(root,'one'),two=path.join(root,'two'),link=path.join(root,'link');
 for(const p of [data,workspace,one,two])fs.mkdirSync(p);
 let app;
 try{
  try{fs.symlinkSync(one,link,'junction');}catch{t.skip('directory junction creation unavailable');return;}
  fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({workspace,workspaceExplicit:true,baseUrl:'http://127.0.0.1:19999/v1',model:'mock',mode:'codex',sandbox:'read-only'}));
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${data}`]});
  await app.evaluate(({dialog},selected)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[selected]});},link);
  const page=await app.firstWindow();await page.waitForFunction(()=>!!window.localAI?.chooseWorkspace);
  const chosen=await page.evaluate(()=>window.localAI.chooseWorkspace());assert.equal(chosen.toLowerCase(),fs.realpathSync(one).toLowerCase());
  fs.unlinkSync(link);fs.symlinkSync(two,link,'junction');
  await assert.rejects(page.evaluate(async p=>window.localAI.saveSettings({additionalDirectories:[p]}),link),/选择器/);
  await page.evaluate(async p=>window.localAI.saveSettings({additionalDirectories:[p]}),chosen);
  const saved=await page.evaluate(()=>window.localAI.getSettings());assert.deepEqual(saved.additionalDirectories.map(x=>x.toLowerCase()),[chosen.toLowerCase()]);
 }finally{if(app)await app.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});

test('settings page adds, persists, reopens and removes an explicitly selected directory', {timeout:60000}, async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.sdk-directories-settings-'));
 const data=path.join(root,'data'),workspace=path.join(root,'workspace'),extra=path.join(root,'extra');for(const p of [data,workspace,extra])fs.mkdirSync(p);
 let app;
 const launch=()=>electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${data}`]});
 try{
  fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({workspace,workspaceExplicit:true,baseUrl:'http://127.0.0.1:19999/v1',model:'mock',mode:'codex',sandbox:'read-only'}));
  app=await launch();await app.evaluate(({dialog},selected)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[selected]});},extra);
  let page=await app.firstWindow();await page.waitForFunction(()=>typeof window.localAI?.getSettings==='function');
  await page.click('#settings-open');await page.click('#additional-directory-add');await page.waitForFunction(()=>document.querySelectorAll('#additional-directory-list .additional-directory').length===1);
  await page.fill('[name=threadSource]','desktop-test');await page.uncheck('[name=skipGitRepoCheck]');
  assert.equal(await page.locator('[name=workspaceNetworkAccess]').isDisabled(),true);await page.selectOption('[name=sandbox]','workspace-write');await page.check('[name=workspaceNetworkAccess]');
  await page.locator('#settings-form button[type=submit]').click();await page.waitForFunction(()=>!document.querySelector('#settings').open);
  await app.close();app=await launch();page=await app.firstWindow();await page.waitForFunction(()=>typeof window.localAI?.getSettings==='function');await page.click('#settings-open');
  assert.equal(await page.locator('[name=threadSource]').inputValue(),'desktop-test');assert.equal(await page.locator('[name=skipGitRepoCheck]').isChecked(),false);assert.equal(await page.locator('[name=workspaceNetworkAccess]').isChecked(),true);
  assert.match(await page.locator('#additional-directory-list').innerText(),/extra/);await page.locator('#additional-directory-list button').click();await page.locator('#settings-form button[type=submit]').click();await page.waitForFunction(()=>!document.querySelector('#settings').open);
  await page.click('#settings-open');assert.equal(await page.locator('#additional-directory-list .additional-directory').count(),0);
 }finally{if(app)await app.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
});
