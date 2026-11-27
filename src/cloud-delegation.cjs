'use strict';
// Only the explicit `text` argument is sent; this module never reads files,
// environment variables, session history, or model-provided URLs.
const ENDPOINTS=Object.freeze({
  deepseek:Object.freeze({cn:'https://api.deepseek.com/chat/completions',global:'https://api.deepseek.com/chat/completions'}),
  kimi:Object.freeze({cn:'https://api.moonshot.cn/v1/chat/completions',global:'https://api.moonshot.ai/v1/chat/completions'}),
  minimax:Object.freeze({cn:'https://api.minimaxi.com/v1/chat/completions',global:'https://api.minimax.io/v1/chat/completions'}),
});
const MAX_INPUT_BYTES=128*1024;
/** Send one explicitly supplied message to a fixed provider endpoint. */
async function delegate({provider,region='cn',model,apiKey,text,signal,fetchImpl=globalThis.fetch,timeoutMs=120000}={}) {
  if(typeof provider!=='string'||!Object.hasOwn(ENDPOINTS,provider)) throw new Error('不支持的云端服务商');
  if(!['cn','global'].includes(region)) throw new Error('不支持的服务区域');
  if(typeof model!=='string'||!model.trim()||model.length>128||/[\r\n]/.test(model)) throw new Error('模型 ID 无效');
  if(typeof apiKey!=='string'||!apiKey.trim()||apiKey.length>4096||/[\r\n]/.test(apiKey)) throw new Error('API 密钥无效');
  if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text,'utf8')>MAX_INPUT_BYTES) throw new Error('发送内容为空或超过 128 KB');
  if(typeof fetchImpl!=='function') throw new Error('请求功能不可用');
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000) throw new Error('请求超时设置无效');
  const timeout=AbortSignal.timeout(timeoutMs);
  const requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
  let response;
  try {
    response=await fetchImpl(ENDPOINTS[provider][region],{
      method:'POST',redirect:'error',signal:requestSignal,
      headers:{'Content-Type':'application/json','Authorization':`Bearer ${apiKey}`},
      body:JSON.stringify({model:model.trim(),messages:[{role:'user',content:text}],...(provider==='minimax'?{max_completion_tokens:8192}:{max_tokens:4096}),stream:false}),
    });
  } catch (_) {
    if(signal?.aborted) throw new Error('云端请求已取消');
    if(timeout.aborted) throw new Error('云端请求超时');
    throw new Error('无法连接云端服务，或服务试图重定向');
  }
  if(response.redirected || response.status>=300 && response.status<400) throw new Error('云端服务返回重定向，已拒绝');
  if(!response.ok) throw new Error(`云端服务请求失败（HTTP ${Number(response.status)||0}）`);
  let data; try {data=await response.json();} catch (_) {throw new Error('云端服务返回了无效响应');}
  if(data?.base_resp && Number(data.base_resp.status_code)!==0) throw new Error(`云端服务返回错误（代码 ${Number(data.base_resp.status_code)||0}）`);
  const choice=data?.choices?.[0]; const content=choice?.message?.content;
  if(typeof content!=='string'||!content.trim()) throw new Error('云端模型没有返回可见正文');
  return {text:content,finishReason:typeof choice.finish_reason==='string'?choice.finish_reason:null,usage:data?.usage&&typeof data.usage==='object'?{promptTokens:data.usage.prompt_tokens??null,completionTokens:data.usage.completion_tokens??null}:null};
}
module.exports={delegate,ENDPOINTS,MAX_INPUT_BYTES};
