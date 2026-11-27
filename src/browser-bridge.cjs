'use strict';
const http=require('node:http');const crypto=require('node:crypto');
const {createBrowserTools,isAllowedUrl,tools}=require('./browser-mcp.cjs');
const schemas=Object.freeze(Object.fromEntries(tools.map(t=>[t.name,t.inputSchema])));
function validateCall(name,args,origin){
 if(typeof name!=='string'||!Object.hasOwn(schemas,name)||!args||typeof args!=='object'||Array.isArray(args))throw new Error('无效的浏览器工具请求');
 const schema=schemas[name];if(Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k))||(schema.required||[]).some(k=>!Object.hasOwn(args,k)))throw new Error('浏览器工具参数无效');
 for(const [key,value] of Object.entries(args))if(typeof value!=='string'||value.length>(key==='text'?10000:key==='url'?2048:500)||/[\0]/.test(value))throw new Error('浏览器工具参数无效');
 if(name==='browser_open'&&!isAllowedUrl(args.url,origin))throw new Error('仅允许访问用户选定的本机站点');
}
async function startBrowserBridge({approvedOrigin,createTools=createBrowserTools,beforeTool}={}){
 if(typeof approvedOrigin!=='string'||!isAllowedUrl(approvedOrigin,approvedOrigin))throw new Error('必须指定本机 HTTP 站点的完整 origin');
 if(beforeTool!==undefined&&typeof beforeTool!=='function')throw new Error('浏览器前置检查无效');
 const browser=createTools({approvedOrigin});const token=crypto.randomBytes(32).toString('hex');let closed=false,queue=Promise.resolve();const sockets=new Set();
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
  const reply=(code,data)=>{if(res.destroyed||res.writableEnded)return;if(!res.headersSent)res.writeHead(code);res.end(JSON.stringify(data));};
  if(closed||req.method!=='POST'||req.url!==`/${token}/invoke`)return reply(404,{error:'未找到浏览器任务'});
  let chunks=[],size=0;try{for await(const chunk of req){size+=chunk.length;if(size>32768)return reply(413,{error:'请求过大'});chunks.push(chunk);}}catch{return reply(400,{error:'请求无效'});}
  let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['name','arguments'].includes(k)))throw new Error();validateCall(body.name,body.arguments,approvedOrigin);}catch{return reply(400,{error:'浏览器工具参数无效或超出授权站点'});}
  const run=async()=>{if(closed||res.destroyed)return;try{if(beforeTool)await beforeTool(`local_browser.${body.name}`);if(closed||res.destroyed)return;const result=await browser.call(body.name,body.arguments);reply(200,{result});}catch(e){reply(400,{error:String(e.message||'浏览器操作失败').slice(0,300).split(token).join('[隐藏]')});}};
  queue=queue.then(run,run);await queue;
 });
 server.headersTimeout=10000;server.requestTimeout=10000;server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}catch(e){await browser.close();throw e;}
 return {url:`http://127.0.0.1:${server.address().port}/${token}/invoke`,close:async()=>{if(closed)return;closed=true;for(const socket of sockets)socket.destroy();const stopped=new Promise(resolve=>server.close(resolve));const cleanup=(async()=>{await browser.close();await queue;await browser.close();})();let timer;try{await Promise.race([cleanup,new Promise(resolve=>{timer=setTimeout(resolve,35000);timer.unref();})]);}finally{clearTimeout(timer);}await stopped;}};
}
module.exports={startBrowserBridge,validateCall};
