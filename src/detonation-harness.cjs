'use strict';
const fs=require('node:fs');
const {chromium}=require('playwright-core');
const DEFAULT_UA='Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
function browserPath(){const paths=[...(process.platform==='linux'?['/browser/chrome-linux64/chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome']:[]),process.env.PROGRAMFILES&&`${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,process.env['PROGRAMFILES(X86)']&&`${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,process.env.PROGRAMFILES&&`${process.env.PROGRAMFILES}\\Microsoft\\Edge\\Application\\msedge.exe`].filter(Boolean);const found=paths.find(p=>fs.existsSync(p));if(!found)throw Error('未找到 Chrome 或 Edge');return found;}
async function runDetonation({html,htmlBase64,userAgent=DEFAULT_UA,platform='iPhone',locale='en-US',timezone='UTC',startTime='2025-01-01T00:00:00Z',durationMs=120000,scenario='silent',gatePath='/gate.html',beaconPath='/c2/api/visit',successMessage='__labPeOk',signal}={}){
 let sample;if(htmlBase64!==undefined){if(typeof htmlBase64!=='string'||htmlBase64.length>1398104||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(htmlBase64))throw Error('样本字节格式无效');sample=Buffer.from(htmlBase64,'base64');}else{if(typeof html!=='string')throw Error('样本 HTML 无效');sample=Buffer.from(html,'utf8');}if(!sample.length||sample.length>1024*1024)throw Error('样本 HTML 必须为 1 MB 以内');
 if(typeof platform!=='string'||!platform.trim()||platform.length>128||typeof locale!=='string'||!locale.trim()||locale.length>64||typeof timezone!=='string'||!timezone.trim()||timezone.length>128)throw Error('平台、语言或时区无效');try{new Intl.DateTimeFormat(locale,{timeZone:timezone});}catch{throw Error('语言区域或时区无效');}
 if(typeof userAgent!=='string'||userAgent.length>512||/[\r\n]/.test(userAgent))throw Error('无效 UA');
 const start=Date.parse(startTime);if(!Number.isFinite(start))throw Error('无效起始时间');
 if(!Number.isInteger(durationMs)||durationMs<0||durationMs>180000)throw Error('模拟时长须在 0 到 180000 毫秒之间');
 if(!['silent','success','delayed'].includes(scenario))throw Error('无效桩场景');
 for(const p of [gatePath,beaconPath])if(typeof p!=='string'||!p.startsWith('/')||p.length>256||/[?#\r\n]/.test(p))throw Error('桩路径无效');
 if(typeof successMessage!=='string'||!successMessage||successMessage.length>256)throw Error('成功消息无效');
 if(signal?.aborted)throw Error('分析已取消');
 const events=[];let truncated=false,browser,context,clockStart=Date.now(),lastVirtual=0;
 const add=(type,data={},time=lastVirtual)=>{if(events.length>=2000){truncated=true;return;}events.push({sequence:events.length+1,timeMs:Math.max(0,Number(time)||0),source:'browser-observer',type,...data});};
 let timeout;const abort=()=>{if(browser)void browser.close().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
 try{
  browser=await chromium.launch({executablePath:browserPath(),headless:true,chromiumSandbox:true,args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-quic'],timeout:15000});
  timeout=setTimeout(abort,30000);
  context=await browser.newContext({userAgent,locale,timezoneId:timezone,serviceWorkers:'block',acceptDownloads:false,viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await context.route('**/*',async route=>{const req=route.request(),url=req.url();let parsed;try{parsed=new URL(url);}catch{};add('request',{url:url.slice(0,2048),method:req.method(),resourceType:req.resourceType()});try{if(req.isNavigationRequest()&&url==='https://lab.invalid/sample.html')return await route.fulfill({status:200,contentType:'text/html',body:sample});if(parsed?.pathname===beaconPath)return await route.fulfill({status:204,body:''});if(parsed?.pathname===gatePath){const wait=scenario==='delayed'?3000:0;const body=scenario==='silent'?'<!doctype html><title>stub</title>':`<!doctype html><script>setTimeout(()=>parent.postMessage(${JSON.stringify(successMessage).replace(/</g,'\\u003c')},'*'),${wait})<\/script>`;return await route.fulfill({status:200,contentType:'text/html',body});}return await route.abort('blockedbyclient');}catch{}});
  if(typeof context.routeWebSocket!=='function')throw Error('当前浏览器不支持 WebSocket 拦截');
  await context.routeWebSocket('**/*',ws=>{add('websocket_blocked',{url:String(ws.url()).slice(0,2048)});ws.close();});
  await context.exposeBinding('__harnessEvent',(_,event)=>{if(!event||typeof event!=='object'||!['iframe_src','iframe_create','storage_set','message','dom_change','probe_truncated'].includes(event.type))return;if(event.type==='probe_truncated')truncated=true;const safe={source:'page-hook-untrusted'};for(const key of ['value','key','origin','data'])if(typeof event[key]==='string')safe[key]=event[key].slice(0,512);if(Number.isInteger(event.added))safe.added=Math.max(0,Math.min(event.added,10000));add(event.type,safe,lastVirtual);});
  await context.addInitScript(({epoch,platform})=>{
   try{Object.defineProperty(Navigator.prototype,'platform',{get:()=>platform,configurable:true});}catch{}
   let count=0;const emit=(type,data={})=>{if(count++>=2000){if(count===2001)try{window.__harnessEvent({type:'probe_truncated'});}catch{}return;}try{window.__harnessEvent({type,timeMs:Math.max(0,Date.now()-epoch),...data});}catch{}};
   const desc=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');if(desc?.set)Object.defineProperty(HTMLIFrameElement.prototype,'src',{...desc,set(v){emit('iframe_src',{value:String(v).slice(0,2048)});return desc.set.call(this,v);}});
   const setAttr=Element.prototype.setAttribute;Element.prototype.setAttribute=function(k,v){if(this.tagName==='IFRAME'&&String(k).toLowerCase()==='src')emit('iframe_src',{value:String(v).slice(0,2048)});return setAttr.call(this,k,v);};
   const create=document.createElement.bind(document);document.createElement=function(name,...rest){if(String(name).toLowerCase()==='iframe')emit('iframe_create');return create(name,...rest);};
   const set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){emit('storage_set',{key:String(k).slice(0,256),value:String(v).slice(0,512)});return set.call(this,k,v);};
   addEventListener('message',e=>emit('message',{origin:String(e.origin).slice(0,512),data:typeof e.data==='string'?e.data.slice(0,512):'[non-string]'}));
   new MutationObserver(records=>{for(const r of records){if(r.type==='childList'&&r.addedNodes.length)emit('dom_change',{added:r.addedNodes.length});}}).observe(document,{childList:true,subtree:true});
  },{epoch:start,platform});
  const page=await context.newPage();page.on('popup',p=>p.close().catch(()=>{}));page.on('framenavigated',frame=>{if(frame===page.mainFrame())add('navigation',{url:frame.url().slice(0,2048)});});
  await page.clock.install({time:new Date(start)});
  await page.goto('https://lab.invalid/sample.html',{waitUntil:'domcontentloaded',timeout:10000});
  for(let elapsed=0;elapsed<durationMs;){const step=Math.min(1000,durationMs-elapsed);await page.clock.runFor(step);elapsed+=step;lastVirtual=elapsed;await new Promise(resolve=>setImmediate(resolve));}
  if(signal?.aborted)throw Error('分析已取消');
  return {version:1,identity:{userAgent,platform,locale,timezone,browser:browser.version(),platformSimulation:'navigator.platform override; detectable and not a real iOS device'},scenario,stub:{gatePath,beaconPath,successMessage},simulated:true,isolation:'Playwright 网络路由与 DNS 黑洞；不是虚拟机或操作系统级隔离。页面探针可被样本伪造或绕过；事件时间为采样近似值。URL 和存储值可能含敏感信息' ,startTime:new Date(start).toISOString(),durationMs,events,truncated,elapsedRealMs:Date.now()-clockStart};
 }catch(e){if(signal?.aborted)throw Error('分析已取消');throw new Error(`行为采集失败：${e.message}`);}finally{clearTimeout(timeout);signal?.removeEventListener('abort',abort);if(context)await context.close().catch(()=>{});if(browser)await browser.close().catch(()=>{});}
}
module.exports={runDetonation};
