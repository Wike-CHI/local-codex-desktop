'use strict';
const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex-diagnostic-ui-'));let app;
 try{
  fs.mkdirSync(path.join(dir,'codex-home'));
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:['.',`--user-data-dir=${dir}`]});
  const page=await app.firstWindow();
  await page.waitForFunction(()=>document.getElementById('workspace-label').textContent.trim().length>0,null,{timeout:15000});
  await page.click('#settings-open');await page.click('#codex-diagnose');
  await page.waitForFunction(()=>{const button=document.getElementById('codex-diagnose'),text=document.getElementById('codex-diagnose-result').textContent;return !button.disabled&&(text.includes('隔离目录中的 SDK + CLI 本地模拟请求：')||text==='诊断未能完成，请稍后重试。');},null,{timeout:65000});
  const observed=await page.evaluate(()=>{const text=document.getElementById('codex-diagnose-result').textContent;const outcome=(text.match(/隔离目录中的 SDK \+ CLI 本地模拟请求：(成功|超时|执行失败|已取消|进程保护不可用)/)||[])[1]||'不可用';const candidates=['等待本地模拟服务启动','等待进程保护准备','等待 SDK 加载','等待 CLI 发起本地请求','本地请求尚未完整到达','本地请求已接收，等待完成事件','已收到完成事件；SDK 事件流收尾超时','已收到完成事件，等待 SDK 事件流收尾','SDK 事件流已结束，未收到完成事件','等待 SDK/CLI 退出','SDK 事件流已结束'];const stage=candidates.find(value=>text.includes(`当前阶段：${value}（`))||'不可用';const elapsed=(text.match(/当前阶段：[^\n]*（(\d+) ms）/)||[])[1];return {outcome,stage,elapsedMs:elapsed===undefined?null:Number(elapsed),homeEnumerated:text.includes('当前账户枚举 成功'),probeSucceeded:text.includes('临时文件读写 成功'),turnCompleted:text.includes('已收到完成事件'),streamEnded:text.includes('SDK 事件流已结束')};});
  console.log(JSON.stringify(observed));
  if(observed.outcome!=='成功'||observed.stage!=='SDK 事件流已结束'||!observed.homeEnumerated||!observed.probeSucceeded||!observed.turnCompleted||!observed.streamEnded)throw new Error('diagnostic-result-not-successful');
  console.log('PASS: Electron 设置窗口可调用诊断，显示实际目录探针和隔离 SDK 请求结果');
 }finally{if(app)await app.close();}
})().catch(error=>{console.error('FAIL: Electron 诊断窗口测试失败',error.message==='diagnostic-result-not-successful'?'diagnostic-result-not-successful':'test-or-wait-failed');process.exitCode=1;});
