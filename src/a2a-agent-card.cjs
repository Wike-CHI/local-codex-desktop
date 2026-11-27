'use strict';
const {CATALOG_ID,DYNAMIC_CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID,getCatalog,isCatalog}=require('./a2ui-catalog.cjs');
const EXTENSION='https://a2ui.org/a2a-extension/a2ui/v1.0';
const MAX_CARD=256*1024;

function negotiate(card,preferred,{allowDynamic=false}={}){
 const extensions=card?.capabilities?.extensions;
 if(!Array.isArray(extensions))return {mode:'none',capabilities:{'1.0':{supportedCatalogIds:[]}}};
 const matches=extensions.filter(x=>x?.uri===EXTENSION);
 if(matches.length!==1)return {mode:'none',capabilities:{'1.0':{supportedCatalogIds:[]}}};
 const params=matches[0].params;
 if(!params||typeof params!=='object'||Array.isArray(params))return {mode:'none',capabilities:{'1.0':{supportedCatalogIds:[]}}};
 const wanted=preferred&&isCatalog(preferred,{allowDynamic})?preferred:(allowDynamic?DYNAMIC_CATALOG_ID:CATALOG_ID);
 if(params.acceptsInlineCatalogs===true)return {mode:'inline',catalogId:wanted,capabilities:{'1.0':{supportedCatalogIds:[wanted],inlineCatalogs:[getCatalog(wanted,{allowDynamic})]}}};
 const ids=Array.isArray(params.supportedCatalogIds)?params.supportedCatalogIds:[];
 const selected=ids.includes(wanted)?wanted:!preferred?[...(allowDynamic?[CATALOG_ID]:[]),CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID].find(id=>ids.includes(id)):undefined;
 if(selected)return {mode:'registered',catalogId:selected,capabilities:{'1.0':{supportedCatalogIds:[selected]}}};
 return {mode:'none',capabilities:{'1.0':{supportedCatalogIds:[]}}};
}

// The card URL is explicitly configured by the user; no credential is ever
// sent, even to the RPC origin. Redirects are refused and bodies are bounded.
function validateCardUrl(cardUrl){
 let url;try{url=new URL(cardUrl);}catch{throw Error('Agent Card 地址无效');}
 if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw Error('Agent Card 地址仅支持 HTTPS 或本机 HTTP');
 return url.href;
}
async function readAgentCard(cardUrl,{signal,timeoutMs=10000,fetchImpl=fetch}={}){
 const target=validateCardUrl(cardUrl);
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)throw Error('Agent Card 超时无效');
 const controller=new AbortController(),combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;const timer=setTimeout(()=>controller.abort(Error('Agent Card 请求超时')),timeoutMs);let response;
 try{
  response=await fetchImpl(target,{method:'GET',redirect:'error',headers:{accept:'application/json'},signal:combined});
  if(!response.ok||!response.body)throw Error('Agent Card 请求失败');
  const chunks=[];let size=0;for await(const chunk of response.body){combined.throwIfAborted();size+=chunk.byteLength;if(size>MAX_CARD)throw Error('Agent Card 过大');chunks.push(Buffer.from(chunk));}
  let card;try{card=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));}catch{throw Error('Agent Card 格式无效');}
  if(!card||typeof card!=='object'||Array.isArray(card))throw Error('Agent Card 格式无效');return card;
 }finally{clearTimeout(timer);controller.abort();if(response?.body&&!response.body.locked)await response.body.cancel().catch(()=>{});}
}
module.exports={EXTENSION,negotiate,readAgentCard,validateCardUrl};
