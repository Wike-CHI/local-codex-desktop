'use strict';
// Candidate bridge core. Never pass its returned tokens to page JavaScript.
// No production IPC is installed: a future isolated preload must bind each
// token to its verified input element and only forward trusted input events.
const crypto=require('node:crypto');
const {issueDynamicEditContext,describeDynamicControls,registerDynamicDraftLease}=require('./a2ui-dynamic-lease.cjs');
function createDynamicInputOrigin({store,storage}){
 // The estimate includes the worst-case cached 17 journal-derived snapshots,
 // per-instance tree overhead, and token metadata. It is not a heap measure.
 const MAX_CONTEXTS=16,MAX_TOKENS=2000,MAX_ESTIMATED_BYTES=160*1024*1024;
 const tokens=new Map(),contexts=new Map(),ownerFacades=new WeakMap();let estimatedBytes=0,activeOwners=0,nextOwner=0;
 const contextKey=(owner,sessionId,surfaceId)=>JSON.stringify([owner,sessionId,surfaceId]);
 function remove(key){const old=contexts.get(key);if(!old)return;for(const token of old.tokens)tokens.delete(token);contexts.delete(key);estimatedBytes-=old.bytes;}
 function open({owner,sessionId,binding,surfaceId,generation}){
  if(!Number.isSafeInteger(owner)||owner<1||typeof sessionId!=='string'||!sessionId||typeof surfaceId!=='string'||!surfaceId)throw Error('动态表单窗口无效');
  const key=contextKey(owner,sessionId,surfaceId);
  // Fail closed: once a replacement begins, old input cannot be delivered,
  // even if rebuilding the replacement later fails.
  remove(key);
  const session=store.get(sessionId);if(!session||session.id!==sessionId)throw Error('动态表单会话无效');
  const controls=describeDynamicControls({session,binding,surfaceId,generation});
  if(!controls.length)return [];
  const bytes=Buffer.byteLength(JSON.stringify(session.a2uiJournal),'utf8')*68+9*1024*1024+controls.length*1024;
  if(contexts.size>=MAX_CONTEXTS||tokens.size+controls.length>MAX_TOKENS||!Number.isSafeInteger(bytes)||estimatedBytes+bytes>MAX_ESTIMATED_BYTES)throw Error('动态表单输入上下文过多');
  const context=issueDynamicEditContext({session,binding});
  const identities=new Set(),result=[];
  for(const control of controls){const id=JSON.stringify([control.id,control.scope]);if(identities.has(id))throw Error('动态表单实例不唯一');identities.add(id);}
  const created=[];try{for(const control of controls){const token=crypto.randomBytes(32).toString('hex');if(tokens.has(token))throw Error('动态表单输入令牌冲突');tokens.set(token,{owner,sessionId,binding:{...binding},surfaceId,generation,path:control.path,context});created.push(token);result.push({id:control.id,scope:control.scope,token});}}catch(error){for(const token of created)tokens.delete(token);throw error;}
  contexts.set(key,{owner,sessionId,surfaceId,tokens:created,bytes});estimatedBytes+=bytes;
  return result;
 }
 function record({owner,token,value}){
  const item=typeof token==='string'?tokens.get(token):undefined;
  if(!item||owner!==item.owner)throw Error('动态表单输入来源无效');
  registerDynamicDraftLease({store,storage,sessionId:item.sessionId,binding:item.binding,surfaceId:item.surfaceId,generation:item.generation,path:item.path,value,editContext:item.context});
 }
 function removeOwnerContexts(owner){for(const [key,item] of contexts)if(item.owner===owner)remove(key);}
 function closeSession(owner,sessionId){
  if(!Number.isSafeInteger(owner)||owner<1||typeof sessionId!=='string'||!sessionId)throw Error('动态表单窗口或会话无效');
  for(const [key,item] of contexts)if(item.owner===owner&&item.sessionId===sessionId)remove(key);
 }
 function closeView(owner,sessionId,surfaceId){
  if(!Number.isSafeInteger(owner)||owner<1||typeof sessionId!=='string'||!sessionId||typeof surfaceId!=='string'||!surfaceId)throw Error('动态表单视图无效');
  remove(contextKey(owner,sessionId,surfaceId));
 }
 // Owner identity must be the main-process-owned WebContents object, never a
 // number or value supplied by the renderer. Closed objects remain closed in
 // the WeakMap while alive and become collectible when the window is gone.
 function forOwner(ownerIdentity){
  if(!ownerIdentity||typeof ownerIdentity!=='object')throw Error('动态表单窗口无效');
  if(ownerFacades.has(ownerIdentity))return ownerFacades.get(ownerIdentity);
  if(activeOwners>=256||nextOwner>=Number.MAX_SAFE_INTEGER)throw Error('动态表单窗口过多');
  const owner=++nextOwner;activeOwners++;
  let closed=false;const sessions=new Map();
  const live=()=>{if(closed)throw Error('动态表单窗口已关闭');};
  const endView=(sessionId,state,surfaceId)=>{const view=state.views.get(surfaceId);if(view){view.active=false;state.views.delete(surfaceId);}closeView(owner,sessionId,surfaceId);};
  const endSession=sessionId=>{const state=sessions.get(sessionId);if(state){state.active=false;for(const view of state.views.values())view.active=false;sessions.delete(sessionId);}closeSession(owner,sessionId);};
  function beginSession(sessionId){
   live();if(typeof sessionId!=='string'||!sessionId)throw Error('动态表单会话无效');if(sessions.has(sessionId))throw Error('动态表单会话已打开');if(sessions.size>=16)throw Error('动态表单会话过多');
   const state={active:true,views:new Map()};sessions.set(sessionId,state);
   const check=()=>{live();if(!state.active||sessions.get(sessionId)!==state)throw Error('动态表单会话已关闭');};
   return Object.freeze({
    beginView(surfaceId){
     check();if(typeof surfaceId!=='string'||!surfaceId)throw Error('动态表单视图无效');if(state.views.has(surfaceId))throw Error('动态表单视图已打开');if(state.views.size>=16)throw Error('动态表单视图过多');
     const view={active:true,opened:false};state.views.set(surfaceId,view);
     const checkView=()=>{check();if(!view.active||state.views.get(surfaceId)!==view)throw Error('动态表单视图已关闭');};
     return Object.freeze({
      open:({binding,generation})=>{checkView();if(view.opened)throw Error('动态表单视图已打开');view.opened=true;return open({owner,sessionId,binding,surfaceId,generation});},
      close:()=>{checkView();endView(sessionId,state,surfaceId);}
     });
    },
    close(){check();endSession(sessionId);}
   });
  }
  const facade=Object.freeze({
   beginSession,
   record:({token,value})=>{live();return record({owner,token,value});},
   close:()=>{if(closed)return;closed=true;activeOwners--;for(const state of sessions.values()){state.active=false;for(const view of state.views.values())view.active=false;}sessions.clear();removeOwnerContexts(owner);}
  });
  ownerFacades.set(ownerIdentity,facade);return facade;
 }
 function stats(){return {contexts:contexts.size,tokens:tokens.size,estimatedBytes};}
 return {forOwner,stats};
}
module.exports={createDynamicInputOrigin};
