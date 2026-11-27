'use strict';

// A session-owned, bounded record of accepted server messages.  The server
// cannot choose the journal owner: callers supply the already bound identity.
const {createRegistry}=require('../renderer/a2ui-state.js');
const {isCatalog}=require('./a2ui-catalog.cjs');
const {validateComponent}=require('./a2ui-catalog-validate.cjs');
const MAX_ENTRIES=1000, MAX_BYTES=2*1024*1024;
// Cache only validated server state. The serialized journal is compared on
// every transaction, so a changed/replaced session never reuses stale state.
const registryCaches=new WeakMap();
function sameBinding(a,b){return !!a&&!!b&&a.id===b.id&&a.revision===b.revision;}
function assertJournalCatalog(journal,{allowDynamic=false}={}){
 if(!journal||typeof journal!=='object'||Array.isArray(journal))throw Error('A2UI 记录无效或目录已变化');
 if(Object.hasOwn(journal,'catalogId')&&!isCatalog(journal.catalogId,{allowDynamic}))throw Error('A2UI 记录无效或目录已变化');
 return Object.hasOwn(journal,'catalogId')?journal.catalogId:undefined;
}
function validateCatalogMessage(registry,lease,message,catalogId,{allowDynamic=false}={}){
 if(!message||typeof message!=='object'||Array.isArray(message)||message.version!=='1.0')throw Error('A2UI 消息无效');
 const kinds=['createSurface','updateComponents','updateDataModel','deleteSurface'].filter(k=>Object.hasOwn(message,k));
 if(kinds.length!==1||Object.keys(message).some(k=>k!=='version'&&k!==kinds[0]))throw Error('A2UI 消息无效');
 const allowed={createSurface:['surfaceId','catalogId','sendDataModel','components','dataModel'],updateComponents:['surfaceId','components'],updateDataModel:['surfaceId','path','value'],deleteSurface:['surfaceId']};
 const body=message[kinds[0]];if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed[kinds[0]].includes(k)))throw Error('A2UI 消息无效');
 const create=message?.createSurface,update=message?.updateComponents;
 if(create&&create.catalogId!==catalogId)throw Error('A2UI 目录未协商');
 const surface=update?registry.inspect(lease).get(update.surfaceId):null;
 if(update&&surface?.catalogId!==catalogId)throw Error('A2UI 目录未协商');
 for(const component of (create?.components||update?.components||[])){
  if(component&&Object.hasOwn(component,'@catalogId')&&component['@catalogId']!==catalogId)throw Error('A2UI 目录未协商');
  const copy={...component};delete copy['@catalogId'];if(!validateComponent(copy,catalogId,{allowDynamic}))throw Error('A2UI 组件不符合协商目录');
 }
}
function appendA2uiMessage({store,sessionId,binding,message,catalogId,allowDynamic=false}){
 let committed,nextCache;let caches=registryCaches.get(store);if(!caches){caches=new Map();registryCaches.set(store,caches);}
 try{store.updateWithCheckpoint(sessionId,(session,checkpoint)=>{
  if(session.engine!=='a2a'||!sameBinding(session.a2aBinding,binding)||checkpoint?.kind!=='a2a-turn'||checkpoint.phase!=='running'||!sameBinding(checkpoint.binding,binding))throw Error('A2UI 会话绑定或回合已变化');
  const old=Object.hasOwn(session,'a2uiJournal')?session.a2uiJournal:{version:1,binding:{...binding},...(catalogId?{catalogId}:{}),seq:0,entries:[]};
  if(!old||typeof old!=='object'||Array.isArray(old)||old.version!==1||!sameBinding(old.binding,binding)||!Number.isSafeInteger(old.seq)||old.seq<0||!Array.isArray(old.entries)||old.entries.length!==old.seq||old.entries.length>=MAX_ENTRIES||(Object.hasOwn(old,'catalogId')?(!isCatalog(old.catalogId,{allowDynamic})||old.catalogId!==catalogId):catalogId!==undefined))throw Error('A2UI 记录无效或目录已变化');
  const oldJson=JSON.stringify(old),cached=caches.get(sessionId);let registry,lease;
  if(cached?.json===oldJson){registry=cached.registry;lease=cached.lease;}
  else{registry=createRegistry({allowDynamicCatalog:allowDynamic});lease=registry.openOwner(JSON.stringify([sessionId,binding.id,binding.revision]));for(let i=0;i<old.entries.length;i++){const entry=old.entries[i];if(!entry||entry.seq!==i+1)throw Error('A2UI 记录顺序无效');if(catalogId)validateCatalogMessage(registry,lease,entry.message,catalogId,{allowDynamic});registry.apply(lease,entry.message);}}
  let entry;
  try{if(catalogId)validateCatalogMessage(registry,lease,message,catalogId,{allowDynamic});registry.apply(lease,message);entry={seq:old.seq+1,message:structuredClone(message)};}
  catch{const error=new Error('A2UI 消息无效');error.code='A2UI_INVALID';throw error;}
  const next={version:1,binding:{...binding},...(catalogId?{catalogId}:{}),seq:entry.seq,entries:[...old.entries,entry]};
  const json=JSON.stringify(next);if(Buffer.byteLength(json,'utf8')>MAX_BYTES){const error=new Error('A2UI 记录超过限制');error.code='A2UI_INVALID';throw error;}
  session.a2uiJournal=next;committed=entry;nextCache={json,registry,lease};
 });}catch(error){caches.delete(sessionId);throw error;}
 caches.delete(sessionId);caches.set(sessionId,nextCache);if(caches.size>8)caches.delete(caches.keys().next().value);
 return committed;
}
// Prepare off-transaction; the serialized result is immutable until committed.
async function prepareA2uiBatch({session,checkpoint,sessionId,binding,messages,catalogId,signal,checkBinding=()=>{},allowDynamic=false}){
 if(session.engine!=='a2a'||!sameBinding(session.a2aBinding,binding)||checkpoint?.kind!=='a2a-turn'||checkpoint.phase!=='running'||!sameBinding(checkpoint.binding,binding)||!Array.isArray(messages))throw Error('A2UI 会话绑定或回合已变化');
 const old=Object.hasOwn(session,'a2uiJournal')?session.a2uiJournal:{version:1,binding:{...binding},...(catalogId?{catalogId}:{}),seq:0,entries:[]};
 if(!old||typeof old!=='object'||Array.isArray(old)||old.version!==1||!sameBinding(old.binding,binding)||!Number.isSafeInteger(old.seq)||old.seq<0||!Array.isArray(old.entries)||old.entries.length!==old.seq||old.entries.length>MAX_ENTRIES||(Object.hasOwn(old,'catalogId')?(!isCatalog(old.catalogId,{allowDynamic})||old.catalogId!==catalogId):catalogId!==undefined))throw Error('A2UI 记录无效或目录已变化');
 const registry=createRegistry({allowDynamicCatalog:allowDynamic}),lease=registry.openOwner(JSON.stringify([sessionId,binding.id,binding.revision]));
 try{
  let ticks=0;const check=async()=>{if(ticks++%4===0){await new Promise(resolve=>setImmediate(resolve));signal?.throwIfAborted();checkBinding();}};
  for(let i=0;i<old.entries.length;i++){await check();const entry=old.entries[i];if(!entry||entry.seq!==i+1)throw Error('A2UI 记录顺序无效');if(catalogId)validateCatalogMessage(registry,lease,entry.message,catalogId,{allowDynamic});registry.apply(lease,entry.message);}
  const next=structuredClone(old);let invalid=0,accepted=0,bytes=Buffer.byteLength(JSON.stringify(next),'utf8');
  if(bytes>MAX_BYTES)throw Error('A2UI 记录超过限制');
  for(const message of messages){
   await check();if(next.entries.length>=MAX_ENTRIES){invalid++;continue;}
   try{
    const entry={seq:next.seq+1,message:structuredClone(message)};
    const added=Buffer.byteLength(JSON.stringify(entry),'utf8')+(next.entries.length?1:0)+String(entry.seq).length-String(next.seq).length;
    if(bytes+added>MAX_BYTES)throw Error('A2UI 记录超过限制');
    if(catalogId)validateCatalogMessage(registry,lease,entry.message,catalogId,{allowDynamic});
    // Registry.apply validates each operation before mutating its state.
    registry.apply(lease,entry.message);next.seq=entry.seq;next.entries.push(entry);bytes+=added;accepted++;
   }catch{invalid++;}
  }
  signal?.throwIfAborted();checkBinding();return Object.freeze({journalJson:accepted?JSON.stringify(next):null,baseJournalJson:Object.hasOwn(session,'a2uiJournal')?JSON.stringify(session.a2uiJournal):undefined,baseCheckpointJson:JSON.stringify(checkpoint),firstSeq:old.seq+1,accepted,invalid});
 }finally{try{registry.closeOwner(lease);}catch{}}
}
module.exports={appendA2uiMessage,prepareA2uiBatch,assertJournalCatalog,validateCatalogMessage,MAX_ENTRIES,MAX_BYTES};
