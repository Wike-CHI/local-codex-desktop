'use strict';
// Reconstruct the selected session's state from committed server messages.
// Renderer-provided models are assertions, never authoritative state or routing.
const {isDeepStrictEqual}=require('node:util');
const {createRegistry}=require('../renderer/a2ui-state.js');
const {MAX_BYTES,MAX_ENTRIES,assertJournalCatalog,validateCatalogMessage}=require('./a2ui-journal.cjs');
const {validateDrafts,validateChecks,reachable,validateRenderedSurfaces}=require('./a2ui-outbound-policy.cjs');
const {collectInstances,validateInstanceDrafts,validateDynamicCandidate}=require('./a2ui-instance-tree.cjs');
function resolveReference(value,model,paths){
 if(!value||typeof value!=='object'||Array.isArray(value))return value;
 if(Object.keys(value).length!==1||typeof value['@path']!=='string'||!value['@path'].startsWith('/')||/~(?![01])/.test(value['@path']))throw Error('暂不支持此 A2UI 动作绑定');
 const path=value['@path'],keys=path.slice(1).split('/').map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~'));
 if(keys.some(k=>['__proto__','prototype','constructor'].includes(k)))throw Error('A2UI 动作路径无效');
 let result=model;for(const key of keys){if(!result||typeof result!=='object'||!Object.hasOwn(result,key))return undefined;result=result[key];}
 paths.add(path);return result;
}
function prepareA2uiOutbound({sessionId,binding,journal,payload,allowDynamic=false}) {
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||!binding||payload.binding?.id!==binding.id||payload.binding?.revision!==binding.revision)throw Error('A2UI 会话绑定已变化');
 let encoded;try{encoded=JSON.stringify(payload);}catch{throw Error('A2UI 数据无效');}if(typeof encoded!=='string'||Buffer.byteLength(encoded)>1024*1024)throw Error('A2UI 数据无效或过大');
 const record=journal===undefined?{version:1,binding:{...binding},seq:0,entries:[]}:journal;
 const catalogId=assertJournalCatalog(record,{allowDynamic});
 const useDynamic=allowDynamic&&catalogId===require('./a2ui-catalog.cjs').DYNAMIC_CATALOG_ID;
 if(record.version!==1||record.binding?.id!==binding.id||record.binding?.revision!==binding.revision||!Number.isSafeInteger(record.seq)||record.seq<0||record.seq!==payload.seq||!Array.isArray(record.entries)||record.entries.length!==record.seq||record.entries.length>MAX_ENTRIES||Buffer.byteLength(JSON.stringify(record))>MAX_BYTES)throw Error('A2UI 记录已变化，请重新确认');
 const registry=createRegistry({allowDynamicCatalog:allowDynamic}),lease=registry.openOwner(JSON.stringify([sessionId,binding.id,binding.revision]));
 for(let i=0;i<record.entries.length;i++){const entry=record.entries[i];if(entry?.seq!==i+1||!entry.message)throw Error('A2UI 记录顺序无效');if(catalogId)validateCatalogMessage(registry,lease,entry.message,catalogId,{allowDynamic});registry.apply(lease,entry.message);}
 const surfaces=registry.inspect(lease),drafts=payload.drafts;
 const targets=new Set(Array.isArray(drafts)?drafts.filter(d=>Array.isArray(d?.entries)&&d.entries.length).map(d=>d.surfaceId):[]);if(payload.action?.surfaceId)targets.add(payload.action.surfaceId);if(targets.size){if(!useDynamic)validateRenderedSurfaces(surfaces,targets);else{const budget={count:0};for(const [id,surface] of surfaces){if(targets.has(id))collectInstances(surface,budget);else reachable(surface.components,budget,false,surface.data);}}}
 if(!Array.isArray(drafts)||drafts.length>16)throw Error('A2UI 草稿无效');
 const seen=new Set();let count=0;
 for(const draft of drafts){
  if(!draft||typeof draft.surfaceId!=='string'||seen.has(draft.surfaceId)||!Number.isSafeInteger(draft.generation)||!Array.isArray(draft.entries))throw Error('A2UI 草稿无效');
  seen.add(draft.surfaceId);const surface=surfaces.get(draft.surfaceId);if(!surface||surface.generation!==draft.generation)throw Error('A2UI 表单已更新，请重新确认');
  if(useDynamic)validateInstanceDrafts(surface,draft.entries);else validateDrafts(surface,draft.entries);
  const paths=new Set();for(const pair of draft.entries){if(++count>1000||!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||!pair[0].startsWith('/')||paths.has(pair[0]))throw Error('A2UI 草稿无效');paths.add(pair[0]);registry.draft(lease,draft.surfaceId,draft.generation,pair[0],pair[1]);}
 }
 const snapshot=registry.snapshot(lease);
 // JSON round-trip normalizes null prototypes and rejects non-JSON values.
 let asserted;try{asserted=JSON.parse(JSON.stringify(payload.model));}catch{throw Error('A2UI 数据模型无效');}
 if(!isDeepStrictEqual(JSON.parse(JSON.stringify(snapshot)),asserted))throw Error('A2UI 数据模型已变化，请重新确认');
 for(const draft of drafts)if(!Object.hasOwn(snapshot.surfaces,draft.surfaceId))throw Error('此表单未启用模型同步');
 let action,promotions=[];
 if(payload.action!==undefined){
  const a=payload.action,sub=payload.submitted;
  if(!a||typeof a!=='object'||Array.isArray(a)||typeof a.surfaceId!=='string'||typeof a.sourceComponentId!=='string'||typeof a.name!=='string'||!a.name||typeof a.timestamp!=='string'||!Number.isFinite(Date.parse(a.timestamp))||!a.context||typeof a.context!=='object'||Array.isArray(a.context)||a.userMessage!==undefined&&typeof a.userMessage!=='string')throw Error('A2UI 动作无效');
  const surface=surfaces.get(a.surfaceId),component=surface?.components.get(a.sourceComponentId);
  if(!Object.hasOwn(snapshot.surfaces,a.surfaceId)||!component||(!useDynamic&&!reachable(surface.components).has(a.sourceComponentId))||component.component!=='Button'||component.action?.event?.name!==a.name)throw Error('A2UI 动作来源无效');
  if(!useDynamic)validateChecks(surface,component,snapshot.surfaces[a.surfaceId]);
  const event=component.action.event,paths=new Set(),expected={};
  if(useDynamic){
   if(!sub||sub.surfaceId!==a.surfaceId||sub.generation!==surface.generation||!Array.isArray(sub.entries))throw Error('A2UI 提交快照无效');
   const dynamicDraft=drafts.find(d=>d.surfaceId===a.surfaceId);
   validateDynamicCandidate(surface,snapshot.surfaces[a.surfaceId],a,sub,dynamicDraft?.entries||[]);
  } else {
  for(const [key,ref] of Object.entries(event.context||{})){
   if(['__proto__','constructor','prototype'].includes(key))continue;
   const result=resolveReference(ref,snapshot.surfaces[a.surfaceId],paths);
   if(typeof result==='string'||typeof result==='boolean'||typeof result==='number'&&Number.isFinite(result)||result===null||Array.isArray(result)&&result.length<=100&&result.every(x=>typeof x==='string'))expected[key]=result;
  }
  if(!isDeepStrictEqual(expected,a.context))throw Error('A2UI 动作内容已变化，请重新确认');
  const expectedMessage=event.userMessage===undefined?'':resolveReference(event.userMessage,snapshot.surfaces[a.surfaceId],paths);
  if((a.userMessage||'')!==(typeof expectedMessage==='string'?expectedMessage:''))throw Error('A2UI 动作内容已变化，请重新确认');
  if(!sub||sub.surfaceId!==a.surfaceId||sub.generation!==surface.generation||!Array.isArray(sub.entries))throw Error('A2UI 提交快照无效');
  if(sub.entries.some(pair=>!Array.isArray(pair)||!paths.has(pair[0])))throw Error('A2UI 提交路径无效');
  }
  registry.captureSubmission(lease,sub.surfaceId,sub.generation,sub.entries);
  if(sub.entries.length){
   // Promote only the exact committed paths: a synthetic root replacement
   // would spuriously conflict with unrelated drafts in the same surface.
   // Current editable controls accept only strings, booleans or numbers;
   // null would mean deletion on the wire and therefore cannot be promoted.
   promotions=sub.entries.map(([path,value])=>{if(value===null)throw Error('暂不支持提交空值');return {version:'1.0',updateDataModel:{surfaceId:sub.surfaceId,path,value:structuredClone(value)}};});
  }
  action={version:'1.0',action:{name:a.name,surfaceId:a.surfaceId,sourceComponentId:a.sourceComponentId,timestamp:a.timestamp,context:JSON.parse(JSON.stringify(a.context)),...(a.userMessage!==undefined?{userMessage:a.userMessage}:{})}};
  if(Buffer.byteLength(JSON.stringify(action))>256*1024)throw Error('A2UI 动作过大');
 }else if(payload.submitted!==undefined)throw Error('A2UI 提交快照无效');
 return {snapshot,action,seq:record.seq,promotions};
}
module.exports={prepareA2uiOutbound};
