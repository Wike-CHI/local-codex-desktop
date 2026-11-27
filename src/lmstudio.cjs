'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {budgetMessages,isCompletedAssistant}=require('./context-budget.cjs');
const {resolveContext}=require('./model-info.cjs');

function readBounded(file,limit){
  const fd=fs.openSync(file,'r');try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>limit)throw Error('附件不是文件或超过大小限制');const buffer=Buffer.allocUnsafe(limit+1);let size=0;while(size<buffer.length){const n=fs.readSync(fd,buffer,size,Math.min(65536,buffer.length-size),null);if(!n)break;size+=n;}if(size>limit)throw Error('附件超过大小限制');return buffer.subarray(0,size);}finally{fs.closeSync(fd);}
}
function contextError(value){return value?.error?.code==='context_length_exceeded'||value?.error?.type==='context_length_exceeded';}
async function isContextError(response){
  if(!response.body)return false;const reader=response.body.getReader();let size=0;const chunks=[];
  let timer;const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),2000);});
  try{while(true){const item=await Promise.race([reader.read(),timeout]);if(!item)return false;const {done,value}=item;if(done)break;size+=value.byteLength;if(size>65536)return false;chunks.push(Buffer.from(value));}return contextError(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{return false;}finally{clearTimeout(timer);void reader.cancel().catch(()=>{});}
}

function attachmentsToContent(text,files) {
  const parts=[{type:'text',text}];
  for(const file of files) {
    const stat=fs.statSync(file); if(!stat.isFile() || stat.size>5*1024*1024) throw new Error(`附件超过 5 MB 或不是文件：${path.basename(file)}`);
    const ext=path.extname(file).toLowerCase();
    const mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif'}[ext];
    if(mime) parts.push({type:'image_url',image_url:{url:`data:${mime};base64,${readBounded(file,5*1024*1024).toString('base64')}`}});
    else { if(stat.size>200000) throw new Error(`文本附件超过 200 KB：${path.basename(file)}`); const data=readBounded(file,200000); if(data.includes(0)) throw new Error(`不支持二进制附件：${path.basename(file)}`); let decoded;try{decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);}catch{throw new Error(`文本附件必须为 UTF-8：${path.basename(file)}`);}parts.push({type:'text',text:`\n附件 ${path.basename(file)}：\n${decoded}`}); }
  }
  return parts.length===1 ? text : parts;
}
async function streamChat({settings,messages,attachments,signal,onEvent}) {
  const last=messages.length-1;
  const lastMessage=messages[last];
  const currentFiles=Array.isArray(lastMessage?.attachments)?lastMessage.attachments:(attachments||[]);
  const preview=attachmentsToContent(lastMessage?.content||'',currentFiles);
  // Image cost is an estimate, not a measurement of model-specific visual tokens.
  const contentCost=parts=>Array.isArray(parts)?parts.slice(1).reduce((total,part)=>total+(part.type==='text'?part.text.length:3000),0):0;
  const currentAttachmentChars=contentCost(preview);
  const context=await resolveContext(settings);
  const windowSize=context.tokens || null;
  if(!windowSize) onEvent({type:'status',text:'无法识别模型上下文窗口；将在请求大小限制内尽量保留历史，模型服务仍可能报告上下文不足。可在设置中指定实际窗口。'});
  const configured=settings.chatMaxOutputTokens;
  if(configured!==undefined&&configured!==0&&(!Number.isSafeInteger(configured)||configured<512||configured>262144))throw new Error('直接聊天输出上限必须为空或 512–262144 的整数');
  const requested=configured||(windowSize?Math.min(4096,Math.max(512,Math.floor(windowSize/4))):2048);
  // Bound snapshot memory and request size independently of image-token estimates.
  // Prefer the most recent snapshots when a long conversation has many files.
  const cache=new Map();let historicalBytes=0,historicalFiles=0;
  for(const message of messages.slice(0,-1).reverse())for(const file of [...(message.attachments||[])].reverse()){
    if(cache.has(file))continue;
    try{const stat=fs.statSync(file);if(historicalFiles>=10||historicalBytes+stat.size>20*1024*1024){cache.set(file,null);continue;}const content=attachmentsToContent('',[file]);cache.set(file,{cost:contentCost(content),content:content[1]});historicalBytes+=stat.size;historicalFiles++;}catch{cache.set(file,null);}
  }
  const attachmentCost=file=>cache.get(file)?.cost ?? null;
  // First find what can fit with the minimum output. Keep pending user turns
  // and, when possible, the most recent complete turn before allocating output.
  // The character-to-token and image estimates are not a model tokenizer.
  let boundary=messages.length-2;while(boundary>=0&&!isCompletedAssistant(messages[boundary]))boundary--;
  const mandatory=messages.slice(boundary+1);
  const mandatoryJson=JSON.stringify(mandatory.map(m=>({role:m.role,content:m.content,...(m.attachments?.length?{attachments:m.attachments}:{})})));
  const mandatoryChars=mandatoryJson.length+currentAttachmentChars+mandatory.slice(0,-1).reduce((sum,m)=>sum+(m.attachments||[]).reduce((n,file)=>n+(attachmentCost(file)||0),0),0);
  const textBytes=Buffer.byteLength(mandatoryJson,'utf8')+(Array.isArray(preview)?preview.filter(p=>p.type==='text').slice(1).reduce((n,p)=>n+Buffer.byteLength(p.text,'utf8'),0):0)+mandatory.slice(0,-1).reduce((sum,m)=>sum+(m.attachments||[]).reduce((n,file)=>n+(cache.get(file)?.content?.type==='text'?Buffer.byteLength(cache.get(file).content.text,'utf8'):0),0),0);
  if(textBytes>4*1024*1024)throw Error('当前消息及未完成消息超过 4 MiB 的请求大小限制');
  let budget,outputLimit;
  if(!windowSize){
    // The unknown window is not 8192 tokens. Bound the actual UTF-8 request
    // separately, retaining complete recent turns and all unfinished turns.
    const maxRequestBytes=24*1024*1024;
    const contentFor=(m,current)=>m.role==='user'?(current?preview:(m.attachments?.length?[{type:'text',text:m.content},...m.attachments.map(file=>cache.get(file).content)]:m.content)):m.content;
    budget=budgetMessages(messages,{maxChars:maxRequestBytes-1024,attachmentCost,measureMessage:(m,current)=>Buffer.byteLength(JSON.stringify({role:m.role,content:contentFor(m,current)}),'utf8')+128});
    outputLimit=requested;
  }else{
  const capacity=Math.max(mandatoryChars,Math.min(512000,Math.floor((windowSize-1024-512)*0.75)));
  if(mandatoryChars>Math.floor((windowSize-1024-512)*0.75))onEvent({type:'status',text:'本轮输入较长，上下文估算可能不准确；将发送完整输入，由模型服务判断是否超出窗口。'});
  const full=budgetMessages(messages,{maxChars:capacity,currentAttachmentChars,attachmentCost});
  let assistant=full.messages.length-2;while(assistant>=0&&!isCompletedAssistant(full.messages[assistant]))assistant--;
  let recentStart=assistant;while(recentStart>=0&&full.messages[recentStart].role!=='user')recentStart--;
  const essential=full.messages.slice(recentStart>=0?recentStart:assistant+1);
  const essentialSize=budgetMessages(essential,{maxChars:capacity,currentAttachmentChars,attachmentCost}).usedChars;
  const inputChars=Math.max(essentialSize,Math.min(full.usedChars,Math.floor((windowSize-1024)*0.375)));
  outputLimit=Math.max(512,Math.min(requested,windowSize-1024-Math.ceil(inputChars/0.75)));
  if(outputLimit<requested)onEvent({type:'status',text:`输出上限已按上下文窗口从 ${requested} 调整为 ${outputLimit} tokens，为输入和近期对话预留空间。`});
  const maxChars=Math.max(mandatoryChars,Math.min(512000,Math.floor((windowSize-outputLimit-1024)*0.75)));
  budget=budgetMessages(messages,{maxChars,currentAttachmentChars,attachmentCost});
  }
  if(budget.droppedMessages||budget.droppedAttachments) onEvent({type:'status',text:`上下文已控制：本次省略 ${budget.droppedMessages} 条旧消息和 ${budget.droppedAttachments} 个历史附件（原记录保留）`});
  const selected=[];
  for (const m of budget.messages) {
    const content=m.role==='user' ? (m===budget.messages[budget.messages.length-1] ? preview : (m.attachments?.length?[{type:'text',text:m.content},...m.attachments.map(file=>cache.get(file).content)]:m.content)) : m.content;
    const previous=selected[selected.length-1];
    if(m.role==='user' && previous?.role==='user') {
      const blocks=value=>typeof value==='string'?[{type:'text',text:value}]:value;
      previous.content=[...blocks(previous.content),...blocks(content)];
    } else selected.push({role:m.role,content});
  }
  if(!selected.length || last<0) throw new Error('消息为空');
  const body=JSON.stringify({model:settings.model,messages:selected,stream:true,max_tokens:outputLimit});
  if(!windowSize&&Buffer.byteLength(body,'utf8')>24*1024*1024)throw Error('聊天请求超过 24 MiB 的大小限制');
  const response=await fetch(`${settings.baseUrl}/chat/completions`,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(settings.providerMode==='cloud'&&settings.apiKey?{Authorization:`Bearer ${settings.apiKey}`}:{})},body,signal});
  if(!response.ok) {if(await isContextError(response))throw new Error('模型服务报告上下文窗口不足；请缩短输入或检查模型服务的实际上下文配置');throw new Error(`模型聊天请求失败 (${response.status})；请检查 /chat/completions、模型名及密钥`);}
  if(!response.body) throw new Error('模型服务没有返回响应流');
  let pending='',answer='',finish=null,reasoning=false,done=false,totalBytes=0,linesSeen=0,secretTail='';
  const secret=settings.providerMode==='cloud'&&typeof settings.apiKey==='string'?settings.apiKey:'';
  const prefix=new Uint32Array(secret.length);for(let i=1,j=0;i<secret.length;i++){while(j&&secret[i]!==secret[j])j=prefix[j-1];if(secret[i]===secret[j])j++;prefix[i]=j;}
  function publish(token){
    const combined=secretTail+token;let matched=0;
    if(secret)for(let i=0;i<combined.length;i++){while(matched&&combined[i]!==secret[matched])matched=prefix[matched-1];if(combined[i]===secret[matched])matched++;if(matched===secret.length){onEvent({type:'replace',text:''});throw Error('模型回复包含连接凭据，已停止显示和保存');}}
    const safe=combined.slice(0,combined.length-matched);secretTail=combined.slice(combined.length-matched);if(answer.length+safe.length+secretTail.length>4*1024*1024)throw Error('模型回复超过大小限制');if(safe){answer+=safe;onEvent({type:'delta',text:safe});}
  }
  const decoder=new TextDecoder();
  const consume=(line)=>{
    if(++linesSeen>65536)throw Error('模型响应事件数量超过限制');
    if(!line.startsWith('data:')) return;
    const data=line.slice(5).trim(); if(!data)return;if(data==='[DONE]'){done=true;return;}
    let chunk; try { chunk=JSON.parse(data); } catch { throw new Error('模型服务返回了无效的流数据'); }
    if(chunk.error) {if(contextError(chunk))throw new Error('模型服务报告上下文窗口不足；请缩短输入或检查模型服务的实际上下文配置');throw new Error('模型服务报告流式请求错误，请检查服务端日志');}
    const choice=chunk.choices?.[0]; if(!choice) return;
    if(choice.delta?.reasoning_content && !reasoning) { reasoning=true; onEvent({type:'status',text:'模型正在思考…'}); }
    const token=choice.delta?.content; if(typeof token==='string'&&token)publish(token);
    if(choice.finish_reason!==undefined&&choice.finish_reason!==null){if(choice.finish_reason==='content_filter')throw Error('模型服务因内容过滤中止了回复');if(['tool_calls','function_call'].includes(choice.finish_reason))throw Error('模型请求了工具调用，直接聊天不支持执行工具');if(!['stop','length'].includes(choice.finish_reason))throw Error('模型返回了不受支持的结束状态');finish=choice.finish_reason;}
  };
  const reader=response.body.getReader();
  try{while(!done){const {done:ended,value}=await reader.read();if(ended)break;totalBytes+=value.byteLength;if(totalBytes>16*1024*1024)throw Error('模型响应流超过大小限制');pending+=decoder.decode(value,{stream:true});const lines=pending.split(/\r?\n/);pending=lines.pop();for(const line of lines){if(line.length>2*1024*1024)throw Error('模型响应事件超过大小限制');consume(line);if(done)break;}if(pending.length>2*1024*1024)throw Error('模型响应事件超过大小限制');}if(!done){pending+=decoder.decode();if(pending)consume(pending);}}finally{void reader.cancel().catch(()=>{});}
  if(!finish) throw new Error('连接在模型完成前中断，回答可能不完整');
  if(secretTail){answer+=secretTail;onEvent({type:'delta',text:secretTail});}
  if(!answer) throw new Error(finish==='length' ? '模型耗尽输出额度但没有给出正文；可能长时间处于思考状态。' : '模型没有返回可见正文。');
  return {text:answer,finishReason:finish};
}
module.exports={streamChat,attachmentsToContent};
