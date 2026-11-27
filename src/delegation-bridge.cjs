'use strict';
const http=require('node:http');
const crypto=require('node:crypto');
const {delegate}=require('./cloud-delegation.cjs');

// A single pre-authorized, immutable payload is held only by the application.
async function startDelegationBridge({task,delegateImpl=delegate,ttlMs=300000}={}) {
  if(!task || typeof task!=='object' || typeof task.text!=='string' || !task.text.trim() || typeof task.apiKey!=='string' || !task.apiKey.trim()) throw new Error('预授权任务无效');
  if(!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>3600000) throw new Error('预授权有效期无效');
  let approved=Object.freeze({provider:task.provider,region:task.region,model:task.model,apiKey:task.apiKey,text:task.text});
  const token=crypto.randomBytes(32).toString('hex'); const deadline=Date.now()+ttlMs;
  let consumed=false,closed=false; const controller=new AbortController(); const sockets=new Set();
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
    const fail=(status,message)=>{if(!res.headersSent)res.writeHead(status);if(!res.writableEnded)res.end(JSON.stringify({error:message}));};
    if(closed || req.method!=='POST' || req.url!==`/${token}/invoke`) return fail(404,'未找到任务');
    let size=0,chunks=[];
    try {for await(const chunk of req){size+=chunk.length;if(size>32) return fail(400,'不接受工具参数');chunks.push(chunk);}}catch{return fail(400,'无效请求');}
    let params;try{params=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{return fail(400,'无效请求');}
    if(!params || Array.isArray(params)||typeof params!=='object'||Object.keys(params).length) return fail(400,'不接受工具参数');
    if(consumed || Date.now()>=deadline) return fail(410,'任务已使用或已过期');
    consumed=true; // reserve before awaiting to enforce at-most-once, including errors
    const selected=approved;approved=null; // drop stored reference as soon as the request is reserved
    try {
      const result=await delegateImpl({...selected,signal:controller.signal});
      if(typeof result?.text!=='string') throw new Error('invalid response');
      const text=result.text.split(selected.apiKey).join('[密钥已隐藏]');
      res.writeHead(200);res.end(JSON.stringify({text,finishReason:result.finishReason||null}));
    }catch{fail(502,'云端子代理调用失败，已消耗本次授权');}
  });
  server.headersTimeout=10000;server.requestTimeout=10000;
  server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const timer=setTimeout(()=>{approved=null;},ttlMs);timer.unref();
  return {url:`http://127.0.0.1:${server.address().port}/${token}/invoke`,close:async()=>{if(closed)return;closed=true;approved=null;clearTimeout(timer);controller.abort();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}};
}
module.exports={startDelegationBridge};
