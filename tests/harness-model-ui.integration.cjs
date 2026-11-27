'use strict';
const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const root=fs.mkdtempSync(path.join(process.cwd(),'.harness-model-ui-')),data=path.join(root,'data');fs.mkdirSync(data);
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({providerMode:'local',baseUrl:'http://127.0.0.1:19999/v1',model:'local-test',workspace:root,workspaceExplicit:true,mode:'codex',sandbox:'read-only'}));
 const exe=require('../src/runtime-paths.cjs').electronPath();let app;
 try{app=await electron.launch({executablePath:exe,args:['.',`--user-data-dir=${data}`]});const page=await app.firstWindow();await page.click('#harness-open');assert.match(await page.locator('#harness-l2-model').innerText(),/本机.*local-test/);await page.click('#harness-close');
 await page.evaluate(async()=>{const settings=await window.localAI.getSettings();await window.localAI.saveSettings({...settings,providerMode:'cloud',baseUrl:'https://gpu.example.invalid/v1',model:'cloud-test'});});
 await page.click('#harness-open');const text=await page.locator('#harness-l2-model').innerText();assert.match(text,/云端 API.*cloud-test/);assert.match(text,/https:\/\/gpu\.example\.invalid\/v1/);assert.match(text,/发送.*证据摘要/);await page.click('#harness-close');console.log('L2 界面显示本机和云端模型及发送提示通过');
 }finally{if(app)await app.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
})().catch(e=>{console.error(e);process.exitCode=1;});
