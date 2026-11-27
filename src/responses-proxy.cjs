'use strict';
const http=require('node:http'); const {Readable,Transform}=require('node:stream'); const {randomUUID}=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const {validateEndpoint}=require('./model-endpoint.cjs');
const {createResponsesPreview}=require('./responses-preview.cjs');
function convertRequest(body) {
  if(!Array.isArray(body.input)) return body;
  const input=[...body.input]; const merged=[];
  while(input.length && input[0]?.role==='developer') {
    const item=input.shift(); let text='';
    if(typeof item.content==='string') text=item.content;
    else if(Array.isArray(item.content) && item.content.every(x=>x.type==='input_text' && typeof x.text==='string')) text=item.content.map(x=>x.text).join('\n');
    else throw new Error('不支持转换此 developer 消息格式');
    merged.push(text);
  }
  if(input.some(x=>x?.role==='developer')) throw new Error('不支持转换非前置 developer 消息');
  if(!merged.length) return body;
  return {...body,instructions:[body.instructions||'',...merged].filter(Boolean).join('\n\n'),input};
}
function failedEvent(event){return event?.type==='error'||event?.type==='response.failed'||event?.status==='failed'||event?.response?.status==='failed'||event?.error!=null||event?.response?.error!=null;}
const safeFailure='event: error\ndata: {"type":"error","message":"模型服务报告请求错误，请检查服务端日志"}\n\n';
const contextFailure='模型服务报告上下文窗口不足，请缩短消息或附件，或检查模型服务实际配置。';
const markerPattern=/local-response-error-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
function redactProxyMarkers(value){return String(value).replace(markerPattern,'[已隐藏]');}
function proxyFailureMessage(errorText,proxy,aborted=false){
 if(aborted||!proxy?.failureForMarker)return null;
 for(const marker of String(errorText).match(markerPattern)||[]){const kind=proxy.failureForMarker(marker);if(kind)return kind==='context'?contextFailure:'模型服务请求失败，请检查服务连接与配置。';}
 return null;
}
async function isContextError(response){
 if(!response.body)return false;
 if(![400,413,422].includes(response.status)){response.body.cancel().catch(()=>{});return false;}
 const reader=response.body.getReader();let timer;const chunks=[];let size=0;
 try{
  const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),2000);});
  while(true){const part=await Promise.race([reader.read(),timeout]);if(!part)return false;if(part.done)break;size+=part.value.byteLength;if(size>65536)return false;chunks.push(Buffer.from(part.value));}
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
  const allowed=new Set(['context_length_exceeded','context_window_exceeded','max_context_length_exceeded']);
  return [value?.error?.code,value?.error?.type,value?.code,value?.type].some(code=>typeof code==='string'&&allowed.has(code.toLowerCase()));
 }catch{return false;}finally{clearTimeout(timer);reader.cancel().catch(()=>{});}
}
function cloudSseFilter(onEvent){
 const decoder=new StringDecoder('utf8');let buffer='';
 function sanitize(frame,ending){
  const lines=frame.split(/\r?\n/);const data=lines.filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
  if(lines.some(line=>/^event:\s*(error|response\.failed)\s*$/.test(line)))return safeFailure;
  if(!data||data==='[DONE]')return frame+ending;
  let event;try{event=JSON.parse(data);}catch{return safeFailure;}
  if(failedEvent(event))return safeFailure;
  onEvent(event);return frame+ending;
 }
 return new Transform({transform(chunk,enc,callback){try{buffer+=decoder.write(chunk);if(buffer.length>2*1024*1024)throw Error('event too large');let match;while((match=/\r?\n\r?\n/.exec(buffer))){const frame=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);this.push(sanitize(frame,match[0]));}callback();}catch(error){callback(error);}},flush(callback){try{buffer+=decoder.end();if(buffer)this.push(sanitize(buffer,''));callback();}catch(error){callback(error);}}});
}
const reasoningEfforts=new Set(['minimal','low','medium','high','xhigh','max','ultra','persistent']);
async function startResponsesProxy(baseUrl,{providerMode='local',apiKey='',onPreview=()=>{},expectedReasoning='',onReasoningMismatch=()=>{},responseSecrets=[]}={}) {
  baseUrl=validateEndpoint(baseUrl,providerMode);
  if(typeof apiKey!=='string'||/[\r\n]/.test(apiKey))throw new Error('模型 API 密钥无效');
  const token=randomUUID(),failures=new Map();let incomplete=null,reasoningMismatchNotified=false,lastFailure=null,activeRequests=0,overlappingRequests=false;
  const server=http.createServer(async(req,res)=>{
    if(req.method!=='POST'||(req.url||'').split('?')[0]!==`/${token}/v1/responses`) {res.writeHead(404).end();return;}
    // A single Codex turn can issue overlapping upstream requests. The SDK
    // error does not identify which request failed, so never attribute an
    // overlapping turn's final error to a particular upstream response.
    activeRequests++;if(activeRequests>1){overlappingRequests=true;lastFailure=null;}
    let counted=true;const release=()=>{if(counted){counted=false;activeRequests--;}};res.once('finish',release);res.once('close',release);
    const previewId=randomUUID();
    const preview=createResponsesPreview(text=>onPreview({type:'preview',previewId,text}));
    const controller=new AbortController();res.on('close',()=>{preview.close();if(!res.writableFinished)controller.abort();});
    const observe=event=>{preview.accept(event);if(event.type==='response.incomplete'||event.response?.status==='incomplete'||event.response?.incomplete_details||event.response?.finish_reason==='length')incomplete=event.response?.incomplete_details?.reason||'max_output_tokens';};
    try {
      let chunks=[],size=0; for await(const part of req) {size+=part.length;if(size>10*1024*1024)throw new Error('请求过大');chunks.push(part);}
      const body=convertRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const actual=body?.reasoning?.effort;
      if(!reasoningMismatchNotified&&reasoningEfforts.has(expectedReasoning)&&reasoningEfforts.has(actual)&&actual!==expectedReasoning){
        reasoningMismatchNotified=true;
        try{onReasoningMismatch({requested:expectedReasoning,actual});}catch{}
      }
      lastFailure=null;const upstream=await fetch(`${baseUrl.replace(/\/+$/,'')}/responses`,{method:'POST',redirect:'error',headers:{'content-type':'application/json',...(providerMode==='cloud'&&apiKey?{authorization:`Bearer ${apiKey}`}:{})},body:JSON.stringify(body),signal:controller.signal});
      if(!upstream.ok){const context=await isContextError(upstream);if(context&&!overlappingRequests)lastFailure='context';const errorMarker=`local-response-error-${randomUUID()}`;const now=Date.now();for(const [marker,entry] of failures)if(entry.expires<=now)failures.delete(marker);while(failures.size>=256)failures.delete(failures.keys().next().value);failures.set(errorMarker,{kind:context?'context':'other',expires:now+10*60*1000});res.writeHead(upstream.status,{'content-type':'application/json'});res.end(JSON.stringify({error:{...(context?{code:'context_length_exceeded'}:{}),message:(context?contextFailure:upstream.status===404?'服务不支持 /responses；Codex 代理模式需要 Responses API':'模型服务请求失败，HTTP '+upstream.status)+' ['+errorMarker+']'}}));return;}
      const contentType=upstream.headers.get('content-type')||'application/json';
      if(responseSecrets.some(s=>typeof s==='string'&&s)&&!contentType.includes('text/event-stream')){await upstream.body?.cancel();res.writeHead(502,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'含凭据的请求需要可检查的流式响应'}}));return;}
      if(responseSecrets.some(s=>typeof s==='string'&&s)&&upstream.body){res.writeHead(upstream.status,{'content-type':contentType,'cache-control':'no-cache'});const source=Readable.fromWeb(upstream.body),safePreview=require('./responses-safe-preview.cjs').createSafePreview({secrets:responseSecrets,emit:text=>onPreview({type:'preview',previewId,text})}),filter=require('./responses-secret-filter.cjs').secretResponseFilter(responseSecrets,event=>{if(event.type==='response.incomplete'||event.response?.status==='incomplete'||event.response?.incomplete_details||event.response?.finish_reason==='length')incomplete=event.response?.incomplete_details?.reason||'max_output_tokens';});res.once('close',()=>safePreview.close());source.on('data',chunk=>safePreview.write(chunk));source.on('end',()=>safePreview.finish());source.on('error',()=>{safePreview.close();res.destroy();});filter.on('error',()=>{safePreview.close();res.destroy();});source.pipe(filter).pipe(res);return;}
      if(providerMode==='cloud'&&!contentType.includes('text/event-stream')){let size=0,chunks=[];if(upstream.body)for await(const chunk of upstream.body){size+=chunk.length;if(size>2*1024*1024)throw new Error('response too large');chunks.push(chunk);}let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('invalid upstream response');}if(failedEvent(value)){res.writeHead(502,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'模型服务报告请求错误，请检查服务端日志'}}));return;}res.writeHead(upstream.status,{'content-type':contentType,'cache-control':'no-cache'}).end(Buffer.concat(chunks));return;}
      res.writeHead(upstream.status,{'content-type':contentType,'cache-control':'no-cache'});
      if(upstream.body&&providerMode==='cloud'){const source=Readable.fromWeb(upstream.body);const filter=cloudSseFilter(observe);source.on('error',()=>res.destroy());filter.on('error',()=>res.destroy());source.pipe(filter).pipe(res);return;}
      if(upstream.body){const source=Readable.fromWeb(upstream.body);if((upstream.headers.get('content-type')||'').includes('text/event-stream')){const decoder=new StringDecoder('utf8');let buffer='';source.on('data',chunk=>{buffer+=decoder.write(chunk);if(buffer.length>2*1024*1024){incomplete='response_event_too_large';buffer='';return;}let index;while((index=buffer.search(/\r?\n\r?\n/))>=0){const match=/\r?\n\r?\n/.exec(buffer.slice(index));const frame=buffer.slice(0,index);buffer=buffer.slice(index+match[0].length);const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');try{observe(JSON.parse(data));}catch{}}});}source.on('error',()=>res.destroy()).pipe(res);}else res.end();
    }catch(err){if(!res.headersSent){res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:providerMode==='cloud'?'模型服务连接失败或返回无效响应':err.message}}));}else res.destroy();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {baseUrl:`http://127.0.0.1:${server.address().port}/${token}/v1`,failureForMarker(marker){const entry=failures.get(marker);if(!entry)return null;if(entry.expires<=Date.now()){failures.delete(marker);return null;}return entry.kind;},get incomplete(){return incomplete;},get lastFailure(){return lastFailure;},get errorAttributionAmbiguous(){return overlappingRequests;},close:()=>new Promise(resolve=>server.close(resolve))};
}
module.exports={startResponsesProxy,convertRequest,proxyFailureMessage,redactProxyMarkers};
