'use strict';
// Candidate only: no renderer IPC calls this module. A real integration must
// establish edits through an independently trusted input path before enabling.
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {createRegistry}=require('../renderer/a2ui-state.js');
const {validateCatalogMessage,assertJournalCatalog,MAX_ENTRIES,MAX_BYTES}=require('./a2ui-journal.cjs');
const {DYNAMIC_CATALOG_ID}=require('./a2ui-catalog.cjs');
const {collectInstances,resolvePath}=require('./a2ui-instance-tree.cjs');
const digest=value=>createHash('sha256').update(value).digest('hex');
const hashPath=path=>digest(path);
const validBinding=b=>!!b&&typeof b.id==='string'&&b.id.length>0&&typeof b.revision==='string'&&b.revision.length>0;
const editContexts=new WeakMap();
function rebuild(session,binding,seq){
 const journal=session.a2uiJournal;
 if(!journal||assertJournalCatalog(journal,{allowDynamic:true})!==DYNAMIC_CATALOG_ID||journal.version!==1||journal.binding?.id!==binding.id||journal.binding?.revision!==binding.revision||!Number.isSafeInteger(journal.seq)||journal.seq<0||journal.seq>MAX_ENTRIES||!Number.isSafeInteger(seq)||seq<0||seq>journal.seq||!Array.isArray(journal.entries)||journal.entries.length!==journal.seq||Buffer.byteLength(JSON.stringify(journal),'utf8')>MAX_BYTES)throw Error('动态表单历史无效');
 const registry=createRegistry({allowDynamicCatalog:true}),lease=registry.openOwner(JSON.stringify([session.id,binding.id,binding.revision]));
 try{for(let i=0;i<seq;i++){const e=journal.entries[i];if(e?.seq!==i+1)throw Error('动态表单历史无效');validateCatalogMessage(registry,lease,e.message,DYNAMIC_CATALOG_ID,{allowDynamic:true});registry.apply(lease,e.message);}return registry.inspect(lease);}finally{registry.closeOwner(lease);}
}
function overlap(a,b){return a==='/'||b==='/'||a===b||a.startsWith(b+'/')||b.startsWith(a+'/');}
function structuralChange(message,surfaceId,lists,leasedPath){
 const id=message.updateComponents?.surfaceId;if(id===surfaceId)return true;
 if(message.deleteSurface?.surfaceId===surfaceId||message.createSurface?.surfaceId===surfaceId)return true;
 const update=message.updateDataModel;if(update?.surfaceId!==surfaceId)return false;
 const path=update.path===undefined?'/':update.path;
 if(typeof path!=='string'||!path.startsWith('/')||/~(?![01])/.test(path))return true;
 if(overlap(path,leasedPath))return true;
 for(const list of lists){
  if(overlap(path,list)&&(!path.startsWith((list==='/'?'':list)+'/')||path.slice((list==='/'?'':list).length+1).split('/').length===1))return true;
  const prefix=(list==='/'?'':list)+'/';
  if(path.startsWith(prefix)&&leasedPath.startsWith(prefix)){
   const changedRow=path.slice(prefix.length).split('/')[0],leasedRow=leasedPath.slice(prefix.length).split('/')[0];
   if(/^(?:0|[1-9]\d*)$/.test(changedRow)&&changedRow===leasedRow)return true;
  }
 }
 return false;
}
function editable(tree,path){return tree.instances.some(({component:c,scope})=>['TextField','CheckBox','Slider','DateTimeInput','ChoicePicker'].includes(c.component)&&c.value&&typeof c.value==='object'&&!Array.isArray(c.value)&&Object.keys(c.value).length===1&&typeof c.value['@path']==='string'&&resolvePath(c.value['@path'],scope)===path);}
// The opaque context stays in the trusted process. Future IPC integration must
// associate it with the actual displayed revision, never accept it from JS.
function issueDynamicEditContext({session,binding,onRebuild}){
 if(!validBinding(binding)||!session||typeof session.id!=='string'||!session.id||session.engine!=='a2a'||session.a2aBinding?.id!==binding.id||session.a2aBinding?.revision!==binding.revision)throw Error('A2UI 会话绑定已变化');
 const journal=session.a2uiJournal,surfaces=rebuild(session,binding,journal?.seq);
 const token=Object.freeze(Object.create(null));editContexts.set(token,{sessionId:session.id,id:binding.id,revision:binding.revision,seq:journal.seq,prefixHash:digest(JSON.stringify(journal.entries)),surfaces,validation:{hashes:new Map(),states:new Map([[journal.seq,surfaces]]),trees:new Map(),work:0,onRebuild}});return token;
}
function describeDynamicControls({session,binding,surfaceId,generation}){
 if(!validBinding(binding)||!session||session.engine!=='a2a'||session.a2aBinding?.id!==binding.id||session.a2aBinding?.revision!==binding.revision)throw Error('A2UI 会话绑定已变化');
 const surface=rebuild(session,binding,session.a2uiJournal?.seq).get(surfaceId);
 if(!surface||surface.generation!==generation)throw Error('A2UI 表单已变化');
 const tree=collectInstances(surface),out=[];
 for(const {id,scope,component:c} of tree.instances){
  if(!['TextField','CheckBox','Slider','DateTimeInput','ChoicePicker'].includes(c.component))continue;
  const ref=c.value;if(!ref||typeof ref!=='object'||Array.isArray(ref)||Object.keys(ref).length!==1||typeof ref['@path']!=='string')continue;
  const path=resolvePath(ref['@path'],scope);require('./a2ui-instance-tree.cjs').assertStableDraftPaths([path],tree.listPaths);
  out.push({id,scope,path});
 }
 return out;
}
function registerDynamicDraftLease({store,sessionId,binding,surfaceId,generation,path,value,storage,editContext}){
 if(typeof path!=='string'||resolvePath(path)!==path||path==='/'||value===undefined||!validBinding(binding)||typeof surfaceId!=='string'||!Number.isSafeInteger(generation))throw Error('动态表单草稿无效');
 const proof=editContext&&typeof editContext==='object'?editContexts.get(editContext):undefined;
 if(!proof||proof.sessionId!==sessionId||proof.id!==binding.id||proof.revision!==binding.revision)throw Error('动态表单编辑上下文无效');
 if(!storage||typeof storage.isEncryptionAvailable!=='function'||!storage.isEncryptionAvailable()||typeof storage.encryptString!=='function')throw Error('系统安全存储不可用');
 let plain;try{plain=JSON.stringify({path,value});}catch{throw Error('动态表单草稿无效');}
 if(typeof plain!=='string'||Buffer.byteLength(plain,'utf8')>524288)throw Error('动态表单草稿过大');
 const cipher=storage.encryptString(plain);if(!Buffer.isBuffer(cipher)||cipher.length>1048576)throw Error('动态表单草稿加密失败');
 const ciphertext=cipher.toString('base64');
 return store.updateWithCheckpoint(sessionId,(session,checkpoint)=>{
  if(session.engine!=='a2a'||session.a2aBinding?.id!==binding.id||session.a2aBinding?.revision!==binding.revision)throw Error('A2UI 会话绑定已变化');
  const j=session.a2uiJournal;if(!j||j.version!==1||j.catalogId!==DYNAMIC_CATALOG_ID||j.binding?.id!==binding.id||j.binding?.revision!==binding.revision||j.seq!==proof.seq||!Array.isArray(j.entries)||j.entries.length!==j.seq||digest(JSON.stringify(j.entries))!==proof.prefixHash)throw Error('动态表单编辑上下文已过期');
  const surface=proof.surfaces.get(surfaceId);
  if(!surface||surface.generation!==generation)throw Error('A2UI 表单已变化');
  require('./a2ui-instance-tree.cjs').validateInstanceDrafts(surface,[[path,value]]);
  const key=hashPath(path),all=Array.isArray(session.a2uiDynamicLeases)?session.a2uiDynamicLeases:[];
  const matching=all.filter(x=>x?.surfaceId===surfaceId&&x.generation===generation&&x.pathHash===key);
  if(matching.length>1)throw Error('动态表单草稿租约无效');
  let next;
  if(matching.length){proof.validation.work=0;assertOrigin({session,binding,surfaceId,generation,path,validation:proof.validation});next=all.map(x=>x===matching[0]?{...x,ciphertext}:x);}
  else{if(all.length>=1000)throw Error('动态表单草稿租约过多');next=[...all,{surfaceId,generation,pathHash:key,seq:j.seq,prefixHash:digest(JSON.stringify(j.entries)),ciphertext}];}
  if(Buffer.byteLength(JSON.stringify(next),'utf8')>2*1024*1024)throw Error('动态表单草稿总量超过限制');
  session.a2uiDynamicLeases=next;
  return checkpoint;
 });
}
function assertOrigin({session,binding,surfaceId,generation,path,validation}){
 if(!validBinding(binding)||!session||session.engine!=='a2a'||session.a2aBinding?.id!==binding.id||session.a2aBinding?.revision!==binding.revision||typeof path!=='string'||resolvePath(path)!==path||path==='/'||typeof surfaceId!=='string'||!Number.isSafeInteger(generation))throw Error('A2UI 会话绑定已变化');
 const journal=session.a2uiJournal,leases=session.a2uiDynamicLeases;
 if(!journal||!Array.isArray(journal.entries)||!Array.isArray(leases)||leases.length>1000)throw Error('缺少动态表单草稿租约');
 const matches=leases.filter(x=>x?.surfaceId===surfaceId&&x.generation===generation&&x.pathHash===hashPath(path));
 if(matches.length!==1)throw Error('缺少动态表单草稿租约');
 const item=matches[0];if(!Number.isSafeInteger(item.seq)||item.seq<0||item.seq>journal.seq)throw Error('动态表单历史已变化');
 let prefixHash=validation?.hashes.get(item.seq);if(!prefixHash){prefixHash=digest(JSON.stringify(journal.entries.slice(0,item.seq)));validation?.hashes.set(item.seq,prefixHash);}if(prefixHash!==item.prefixHash)throw Error('动态表单历史已变化');
 const lookup=seq=>{if(validation?.states.has(seq))return validation.states.get(seq);if(validation&&validation.states.size>=17)throw Error('动态表单草稿版本过多，请分批处理');const state=rebuild(session,binding,seq);validation?.states.set(seq,state);validation?.onRebuild?.();return state;};
 const current=lookup(journal.seq).get(surfaceId);
 if(!current||current.generation!==generation)throw Error('动态表单已变化');
 const before=lookup(item.seq).get(surfaceId);
 if(!before||before.generation!==generation)throw Error('动态表单已变化');
 const treeKey=JSON.stringify([item.seq,surfaceId,generation]);let tree=validation?.trees.get(treeKey);if(!tree){tree=collectInstances(before);validation?.trees.set(treeKey,tree);}if(!editable(tree,path))throw Error('动态表单草稿来源无效');
 for(let i=item.seq;i<journal.entries.length;i++){if(validation&&++validation.work>100000)throw Error('动态表单检查过于复杂');validation?.onJournalEntry?.();if(structuralChange(journal.entries[i].message,surfaceId,tree.listPaths,path))throw Error('动态表单结构已变化，草稿已保留');}
 return true;
}
function readDynamicDraftLease({session,binding,surfaceId,generation,path,storage,validation}){
 if(!validBinding(binding)||!session||session.engine!=='a2a'||session.a2aBinding?.id!==binding.id||session.a2aBinding?.revision!==binding.revision||typeof path!=='string'||resolvePath(path)!==path||path==='/'||!storage||typeof storage.isEncryptionAvailable!=='function'||!storage.isEncryptionAvailable()||typeof storage.decryptString!=='function')throw Error('动态表单草稿不可用');
 const all=session.a2uiDynamicLeases;if(!Array.isArray(all)||all.length>1000)throw Error('动态表单草稿不可用');
 const matches=all.filter(x=>x?.surfaceId===surfaceId&&x.generation===generation&&x.pathHash===hashPath(path));
 if(matches.length!==1||typeof matches[0].ciphertext!=='string'||matches[0].ciphertext.length>1400000)throw Error('动态表单草稿不可用');
 let data;try{data=JSON.parse(storage.decryptString(Buffer.from(matches[0].ciphertext,'base64')));}catch{throw Error('动态表单草稿无法解密');}
 if(!data||typeof data!=='object'||Array.isArray(data)||data.path!==path||!Object.hasOwn(data,'value'))throw Error('动态表单草稿无效');
 let conflicted=false;try{assertOrigin({session,binding,surfaceId,generation,path,validation});}catch{conflicted=true;}
 return {value:data.value,conflicted};
}
function assertDynamicDraftLease({session,binding,surfaceId,generation,path,value,storage,validation}){
 if(value===undefined)throw Error('动态表单草稿值无效');
 const saved=readDynamicDraftLease({session,binding,surfaceId,generation,path,storage,validation});
 if(saved.conflicted)throw Error('动态表单结构已变化，草稿已保留');
 if(!isDeepStrictEqual(saved.value,value))throw Error('动态表单草稿值已变化');
 return true;
}
// Caller must invoke this using the session object *inside* the same
// updateWithCheckpoint callback that marks the turn running; never use an
// earlier store.get() snapshot to authorize a later transaction.
function assertDynamicDraftsInTransaction({session,binding,drafts,storage,onRebuild,onJournalEntry}){
 if(!Array.isArray(drafts)||drafts.length>16)throw Error('动态表单草稿无效');
 let count=0;const seen=new Set(),origins=new Set(),validation={hashes:new Map(),states:new Map(),trees:new Map(),work:0,onRebuild,onJournalEntry};
 for(const draft of drafts){
  if(!draft||typeof draft.surfaceId!=='string'||!Number.isSafeInteger(draft.generation)||!Array.isArray(draft.entries))throw Error('动态表单草稿无效');
  for(const pair of draft.entries){
   if(++count>1000||!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string')throw Error('动态表单草稿无效');
   const key=JSON.stringify([draft.surfaceId,draft.generation,pair[0]]);if(seen.has(key))throw Error('动态表单草稿无效');seen.add(key);
   const leases=Array.isArray(session?.a2uiDynamicLeases)?session.a2uiDynamicLeases:[];
   const found=leases.filter(x=>x?.surfaceId===draft.surfaceId&&x.generation===draft.generation&&x.pathHash===hashPath(pair[0]));
   if(found.length!==1)throw Error('缺少动态表单草稿租约');origins.add(found[0].seq);if(origins.size>16)throw Error('动态表单草稿版本过多，请分批处理');
   assertDynamicDraftLease({session,binding,surfaceId:draft.surfaceId,generation:draft.generation,path:pair[0],value:pair[1],storage,validation});
  }
 }
 return true;
}
// This must only be exposed through a separately verified explicit discard.
// Ciphertext and origin evidence live in one row and are removed together.
function discardDynamicDraftLease({store,sessionId,binding,surfaceId,generation,path}){
 if(typeof path!=='string'||resolvePath(path)!==path||path==='/'||!validBinding(binding)||typeof surfaceId!=='string'||!Number.isSafeInteger(generation))throw Error('动态表单草稿无效');
 return store.updateWithCheckpoint(sessionId,(session,checkpoint)=>{
  if(session.engine!=='a2a'||session.a2aBinding?.id!==binding.id||session.a2aBinding?.revision!==binding.revision)throw Error('A2UI 会话绑定已变化');
  const all=Array.isArray(session.a2uiDynamicLeases)?session.a2uiDynamicLeases:[],key=hashPath(path);
  session.a2uiDynamicLeases=all.filter(x=>!(x?.surfaceId===surfaceId&&x.generation===generation&&x.pathHash===key));
  return checkpoint;
 });
}
module.exports={issueDynamicEditContext,describeDynamicControls,registerDynamicDraftLease,assertDynamicDraftLease,assertDynamicDraftsInTransaction,readDynamicDraftLease,discardDynamicDraftLease};
