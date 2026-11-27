'use strict';
const fs=require('node:fs');
const readline=require('node:readline');
const {chromium}=require('playwright-core');
const TIMEOUT=10000;
const UA='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
function isAllowedUrl(input,approvedOrigin) {
  try { const u=new URL(input),approved=new URL(approvedOrigin);return approved.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(approved.hostname)&&approved.pathname==='/'&&!approved.search&&!approved.hash&&!approved.username&&!approved.password&&u.origin===approved.origin&&!u.username&&!u.password; } catch { return false; }
}
function findBrowser(){const candidates=[process.env.PROGRAMFILES&&`${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,process.env['PROGRAMFILES(X86)']&&`${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,process.env.PROGRAMFILES&&`${process.env.PROGRAMFILES}\\Microsoft\\Edge\\Application\\msedge.exe`].filter(Boolean);const p=candidates.find(x=>fs.existsSync(x));if(!p)throw new Error('未发现 Chrome 或 Edge，请先安装浏览器');return p;}
function validateArgs(args,fields){if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!fields.includes(k)))throw new Error('无效的工具参数');}
function css(value){if(typeof value!=='string'||!value.trim()||value.length>500||/[\r\n\0]/.test(value))throw new Error('CSS 选择器无效');return `css=${value}`;}
function createBrowserTools({launch=opts=>chromium.launch(opts),browserPath=findBrowser,approvedOrigin}={}) {
 let browser,context,page,opening;let closed=false;
 async function open() {
  if(closed)throw new Error('浏览器会话已关闭');
  if(page && !page.isClosed()) return page;
  if(opening)return opening;
  opening=(async()=>{browser=await launch({executablePath:browserPath(),headless:true,timeout:20000});
  try {
   if(closed)throw new Error('浏览器会话已关闭');
   context=await browser.newContext({viewport:{width:390,height:844},screen:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true,userAgent:UA,serviceWorkers:'block',acceptDownloads:false});
   context.setDefaultTimeout(TIMEOUT);context.setDefaultNavigationTimeout(TIMEOUT);
   await context.route('**/*',route=>isAllowedUrl(route.request().url(),approvedOrigin)?route.continue():route.abort('blockedbyclient'));
   if(typeof context.routeWebSocket!=='function')throw new Error('浏览器运行时不支持 WebSocket 安全拦截');
   await context.routeWebSocket('**/*',ws=>ws.close());
   page=await context.newPage();page.on('popup',p=>p.close().catch(()=>{}));if(closed)throw new Error('浏览器会话已关闭');
   return page;
  } catch(error){await browser.close().catch(()=>{});browser=null;context=null;throw error;}
  })();try{return await opening;}finally{opening=null;}
 }
 function active(){if(!page||page.isClosed()||!isAllowedUrl(page.url(),approvedOrigin))throw new Error('请先打开允许的本地 HTTP 页面');return page;}
 async function call(name,args={}) {
  switch(name) {
   case 'browser_open': {validateArgs(args,['url']);if(!isAllowedUrl(args.url,approvedOrigin))throw new Error('仅允许访问已选定的本机 HTTP 站点');const p=await open();await p.goto(args.url,{waitUntil:'domcontentloaded',timeout:TIMEOUT});if(!isAllowedUrl(p.url(),approvedOrigin))throw new Error('页面重定向到不允许的地址');return {url:p.url(),title:await p.title(),note:'模拟 iPhone 视口，使用 Chromium，并非 iOS 真机或 Safari'};}
   case 'browser_snapshot': {validateArgs(args,[]);const p=active();return {url:p.url(),title:await p.title(),text:(await p.locator('body').innerText({timeout:TIMEOUT})).slice(0,16000)};}
   case 'browser_click': {validateArgs(args,['selector']);const p=active();await p.locator(css(args.selector)).first().click({timeout:TIMEOUT});if(!isAllowedUrl(p.url(),approvedOrigin))throw new Error('页面已跳转到不允许的地址');return {url:p.url(),status:'clicked'};}
   case 'browser_fill': {validateArgs(args,['selector','text']);if(typeof args.text!=='string'||args.text.length>10000)throw new Error('输入内容过长或无效');const p=active();const loc=p.locator(css(args.selector)).first();const type=(await loc.getAttribute('type')||'').toLowerCase();if(['file','password'].includes(type))throw new Error('不能操作文件或密码输入框');await loc.fill(args.text,{timeout:TIMEOUT});return {url:p.url(),status:'filled'};}
   case 'browser_screenshot': {validateArgs(args,[]);const p=active();const b=await p.screenshot({type:'jpeg',quality:65,fullPage:false,timeout:TIMEOUT});if(b.length>2*1024*1024)throw new Error('截图过大');return {image:b.toString('base64'),mimeType:'image/jpeg'};}
   default:throw new Error('未知浏览器工具');
  }
 }
 async function close(){closed=true;if(opening)await opening.catch(()=>{});const old=browser;browser=null;page=null;context=null;if(old)await old.close();}
 return {call,close};
}
const tools=[
 {name:'browser_open',description:'在隔离浏览器中打开本机 HTTP 页面，采用 iPhone 尺寸移动视口；不是 iOS Safari。',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false}},
 {name:'browser_snapshot',description:'读取当前本机页面标题与可见文本。',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'browser_click',description:'点击当前页面中匹配 CSS 选择器的元素。',inputSchema:{type:'object',properties:{selector:{type:'string'}},required:['selector'],additionalProperties:false}},
 {name:'browser_fill',description:'填写当前页面中匹配 CSS 的文本输入框；不支持密码或文件输入。',inputSchema:{type:'object',properties:{selector:{type:'string'},text:{type:'string'}},required:['selector','text'],additionalProperties:false}},
 {name:'browser_screenshot',description:'获取移动视口截图；Chromium 模拟，不是 iOS 真机。',inputSchema:{type:'object',properties:{},additionalProperties:false}},
];
function startStdio(){const browser=createBrowserTools({approvedOrigin:process.env.LOCAL_BROWSER_ORIGIN});const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});let queue=Promise.resolve();const respond=(id,body)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...body})+'\n');rl.on('line',line=>{queue=queue.then(async()=>{let m;try{if(line.length>150000)throw new Error();m=JSON.parse(line);}catch{return;}if(!m||m.jsonrpc!=='2.0'||typeof m.method!=='string'||m.id===undefined)return;try{if(m.method==='initialize')return respond(m.id,{result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'local-browser',version:'1.0.0'}}});if(m.method==='ping')return respond(m.id,{result:{}});if(m.method==='tools/list')return respond(m.id,{result:{tools}});if(m.method!=='tools/call')return respond(m.id,{error:{code:-32601,message:'Method not found'}});const result=await browser.call(m.params?.name,m.params?.arguments??{});const content=result.image?[{type:'image',data:result.image,mimeType:result.mimeType}]:[{type:'text',text:JSON.stringify(result)}];respond(m.id,{result:{content}});}catch(e){respond(m.id,{result:{isError:true,content:[{type:'text',text:String(e.message||'操作失败').slice(0,500)}]}});}}).catch(()=>{});});rl.on('close',()=>{browser.close().finally(()=>process.exit(0));});}
if(require.main===module)startStdio();
module.exports={isAllowedUrl,createBrowserTools,tools};
