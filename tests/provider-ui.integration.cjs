'use strict';
const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.provider-ui-test-'));
 const data=path.join(root,'data');fs.mkdirSync(data);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({workspace:root,workspaceExplicit:true,baseUrl:'http://127.0.0.1:19999/v1',model:'mock',mode:'codex',sandbox:'read-only'}));
 const exe=require('../src/runtime-paths.cjs').electronPath();let app;
 try{
  app=await electron.launch({executablePath:exe,args:['.',`--user-data-dir=${data}`]});
  const page=await app.firstWindow();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.click('#settings-open');await page.selectOption('[name=providerMode]','cloud');
  assert.match(await page.locator('#provider-explanation').innerText(),/Responses API/);
  await page.fill('[name=baseUrl]','https://gpu.example.invalid/v1');await page.fill('[name=apiKey]','provider-ui-test-secret');await page.fill('[name=model]','test-model');
  await page.locator('#settings-form button[type=submit]').click();await page.waitForFunction(()=>!document.querySelector('#settings').open);
  assert.match(await page.locator('#provider-privacy').innerText(),/云端模型/);assert.match(await page.locator('#connection').innerText(),/未检查/);
  const settings=await page.evaluate(()=>window.localAI.getSettings());assert.equal(settings.providerMode,'cloud');assert.equal(settings.hasApiKey,true);assert.equal(settings.apiKey,undefined);
  assert.ok(!fs.readFileSync(path.join(data,'settings.json'),'utf8').includes('provider-ui-test-secret'));
  await page.click('#settings-open');assert.equal(await page.locator('#settings-form [name=apiKey]').inputValue(),'');assert.match(await page.locator('#provider-key-status').innerText(),/已保存/);
  await page.fill('[name=baseUrl]','https://another.example.invalid/v1');assert.match(await page.locator('#provider-key-status').innerText(),/不会发送到新地址/);
  await page.selectOption('#local-service-preset','lmstudio');assert.equal(await page.locator('[name=providerMode]').inputValue(),'local');assert.equal(await page.locator('[name=baseUrl]').inputValue(),'http://127.0.0.1:1235/v1');assert.equal(await page.locator('#provider-key-field').isVisible(),false);await page.click('#settings-cancel');
  assert.deepEqual(errors,[]);console.log('云端设置：隐私提示、加密密钥、地址绑定提示和本地模式通过');
 }finally{if(app)await app.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
})().catch(e=>{console.error(e);process.exitCode=1;});
