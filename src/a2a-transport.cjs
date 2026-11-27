'use strict';

// Narrow A2A 0.3 JSON-RPC streaming transport with the A2UI 1.0 extension.
// This module does not establish surface ownership or apply A2UI messages.
const {randomUUID}=require('node:crypto');
const {validateBearer}=require('./a2a-bearer.cjs');
const EXTENSION='https://a2ui.org/a2a-extension/a2ui/v1.0';
const MIME='application/a2ui+json';
const MAX_REQUEST=1024*1024, MAX_FRAME=1024*1024, MAX_STREAM=8*1024*1024;
function endpoint(value){
 let url;try{url=new URL(value);}catch{throw Error('A2A 地址无效');}
 if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname))))throw Error('A2A 地址仅支持 HTTPS 或本机 HTTP，且不能包含凭据、查询参数或片段');
 return url.href;
}
function boundedJson(value,limit,label){let s;try{s=JSON.stringify(value);}catch{throw Error(`${label}不是有效 JSON`);}if(typeof s!=='string'||Buffer.byteLength(s)>limit)throw Error(`${label}超过限制或无效`);return s;}
function a2uiPart(messages){if(!Array.isArray(messages)||messages.length>500||messages.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw Error('A2UI 消息必须是对象数组');return {kind:'data',data:messages,metadata:{mimeType:MIME}};}
function createTransport({url,bearer='',fetchImpl=fetch,connectTimeoutMs=15000,idleTimeoutMs=30000}={}){
 const target=endpoint(url);
 validateBearer(bearer);
 if(typeof fetchImpl!=='function')throw Error('A2A 网络接口无效');
 if(!Number.isSafeInteger(connectTimeoutMs)||connectTimeoutMs<1||connectTimeoutMs>300000||!Number.isSafeInteger(idleTimeoutMs)||idleTimeoutMs<1||idleTimeoutMs>300000)throw Error('A2A 超时设置无效');
 return {async *stream({text='',messages=[],metadata={},contextId,taskId,signal}={}){
  if(typeof text!=='string'||!Array.isArray(messages)||(!text&&!messages.length)||!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw Error('A2A 消息无效');
  const id=randomUUID(),message={kind:'message',role:'user',messageId:randomUUID(),parts:[],metadata};
  if(text)message.parts.push({kind:'text',text});if(messages.length)message.parts.push(a2uiPart(messages));
  for(const [k,v] of Object.entries({contextId,taskId}))if(v!==undefined){if(typeof v!=='string'||!v||v.length>512)throw Error('A2A 会话标识无效');message[k]=v;}
  const body=boundedJson({jsonrpc:'2.0',id,method:'message/stream',params:{message}},MAX_REQUEST,'A2A 请求');
  const controller=new AbortController(),combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;let timer,response;
  const arm=(ms,label)=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(new Error(label)),ms);};
  try{
  arm(connectTimeoutMs,'A2A 连接超时');
  response=await fetchImpl(target,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','Accept':'text/event-stream','X-A2A-Extensions':EXTENSION,...(bearer?{Authorization:`Bearer ${bearer}`}:{})},body,signal:combined});
  if(!response.ok)throw Error(`A2A 请求失败（HTTP ${response.status}）`);
  if(!/^text\/event-stream(?:\s*;|\s*$)/i.test(response.headers.get('content-type')||'')||!response.body)throw Error('A2A 服务未返回 SSE 流');
  arm(idleTimeoutMs,'A2A 响应空闲超时');
  const decoder=new TextDecoder('utf-8',{fatal:true}),lineBuffer=Buffer.allocUnsafe(MAX_FRAME);let lineSize=0,data=[],size=0,total=0,afterCR=false;
  function parse(){if(!data.length)return null;const raw=data.join('\n');data=[];size=0;let event;try{event=JSON.parse(raw);}catch{throw Error('A2A SSE 数据不是有效 JSON');}if(!event||event.jsonrpc!=='2.0'||event.id!==id||(!Object.hasOwn(event,'result')&&!Object.hasOwn(event,'error'))||(Object.hasOwn(event,'result')&&Object.hasOwn(event,'error')))throw Error('A2A JSON-RPC 响应无效');if(event.error)throw Error('A2A 服务报告 JSON-RPC 错误');if(!event.result||typeof event.result!=='object'||Array.isArray(event.result))throw Error('A2A 响应结果无效');return event.result;}
  function charge(n,frame=true){total+=n;if(total>MAX_STREAM)throw Error('A2A 响应流超过限制');if(frame){size+=n;if(size>MAX_FRAME)throw Error('A2A SSE 帧超过限制');}}
  const cooperate=Symbol('cooperate');
  function* lines(chunk){const bytes=Buffer.from(chunk.buffer,chunk.byteOffset,chunk.byteLength);let pos=0,steps=0,cr=bytes.indexOf(13),lf=bytes.indexOf(10);while(pos<bytes.length){if(++steps%2048===0)yield cooperate;if(afterCR){afterCR=false;if(bytes[pos]===10){charge(1,false);pos++;continue;}}if(cr>=0&&cr<pos)cr=bytes.indexOf(13,pos);if(lf>=0&&lf<pos)lf=bytes.indexOf(10,pos);const end=cr<0?lf:lf<0?cr:Math.min(cr,lf),stop=end<0?bytes.length:end;const n=stop-pos;if(n){charge(n);bytes.copy(lineBuffer,lineSize,pos,stop);lineSize+=n;}pos=stop;if(end<0)break;const separator=bytes[pos++];charge(1);afterCR=separator===13;const line=decoder.decode(lineBuffer.subarray(0,lineSize));lineSize=0;if(!line){const result=parse();size=0;if(result)yield result;continue;}if(line==='data'||line.startsWith('data:'))data.push(line==='data'?'':line.slice(5).replace(/^ /,''));}}
  for await(const chunk of response.body){clearTimeout(timer);combined.throwIfAborted();for(const result of lines(chunk)){combined.throwIfAborted();if(result===cooperate){await new Promise(resolve=>setImmediate(resolve));combined.throwIfAborted();continue;}yield result;combined.throwIfAborted();}combined.throwIfAborted();arm(idleTimeoutMs,'A2A 响应空闲超时');}
  clearTimeout(timer);combined.throwIfAborted();if(lineSize||data.length)throw Error('A2A SSE 流提前结束');
  }finally{clearTimeout(timer);controller.abort();if(response?.body&&!response.body.locked)response.body.cancel().catch(()=>{});}
 }};
}
// Individual application failures do not prevent later array entries.
async function applyA2uiPart(part,apply,onError=()=>{}){if(part?.kind!=='data'||part.metadata?.mimeType!==MIME||!Array.isArray(part.data)||part.data.length>500)throw Error('A2UI DataPart 无效');for(let i=0;i<part.data.length;i++){try{await apply(part.data[i],i);}catch(error){await onError(error,i);}}}
module.exports={createTransport,a2uiPart,applyA2uiPart,EXTENSION,MIME};
