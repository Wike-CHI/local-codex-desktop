'use strict';

// The caller owns session binding and UI events. This service commits each turn
// together with its session and never resends an uncertain remote operation.
const {runA2a}=require('./a2a-runner.cjs');
const {createTransport}=require('./a2a-transport.cjs');
const {createRegistry}=require('../renderer/a2ui-state.js');

// Rebuild from the persisted, bound journal; never infer sync state from the
// renderer or from the last message alone (surfaces can be deleted/recreated).
function journalHasSync(session,binding,{allowDynamic=false}={}){
 if(!Object.hasOwn(session,'a2uiJournal'))return false;
 const journal=session.a2uiJournal;const {assertJournalCatalog,validateCatalogMessage}=require('./a2ui-journal.cjs');const journalCatalog=assertJournalCatalog(journal,{allowDynamic});
 if(journal.version!==1||journal.binding?.id!==binding.id||journal.binding?.revision!==binding.revision||!Number.isSafeInteger(journal.seq)||journal.seq<0||!Array.isArray(journal.entries)||journal.entries.length!==journal.seq||journal.entries.length>1000||Buffer.byteLength(JSON.stringify(journal),'utf8')>2*1024*1024)throw Error('A2UI 历史无效，无法继续发送');
 const registry=createRegistry({allowDynamicCatalog:allowDynamic}),lease=registry.openOwner(JSON.stringify([session.id,binding.id,binding.revision]));
 try{for(let i=0;i<journal.entries.length;i++){const entry=journal.entries[i];if(!entry||entry.seq!==i+1)throw Error('A2UI 历史顺序无效');if(journalCatalog)validateCatalogMessage(registry,lease,entry.message,journalCatalog,{allowDynamic});registry.apply(lease,entry.message);}return Object.keys(registry.snapshot(lease).surfaces).length>0;}finally{registry.closeOwner(lease);}
}
const {appendA2uiMessage}=require('./a2ui-journal.cjs');
const {prepareA2uiOutbound}=require('./a2ui-outbound.cjs');
// If durable recording fails, retain a fail-closed barrier for this Store's
// lifetime. A process restart cannot recover a lost/corrupt database record.
const blockedByStore=new WeakMap();
function blockSession(store,id){let set=blockedByStore.get(store);if(!set){set=new Set();blockedByStore.set(store,set);}set.add(id);}
function isA2aSessionBlockedInProcess(store,id){return blockedByStore.get(store)?.has(id)===true;}
const safeTurnPhases=new Set(['completed','failed','canceled','rejected','input-required','auth-required','not-started']);
// This predicate inspects persisted evidence only; in-process write failures
// are tracked separately by blockedByStore.
function isA2aSessionUncertain(session,checkpoint){
 if(!session||session.engine!=='a2a')return false;
 if(session.a2aBlocked!==undefined&&session.a2aBlocked!==false)return true;
 const binding=session.a2aBinding;
 if(!binding||typeof binding.id!=='string'||!binding.id||typeof binding.revision!=='string'||!binding.revision)return true;
 const drafts=session.prestartDrafts;
 if(drafts!==undefined&&(!Array.isArray(drafts)||drafts.some(d=>!d||typeof d.id!=='string'||!['safe','uncertain','backup'].includes(d.status))))return true;
 const uncertain=(drafts||[]).filter(d=>d.status==='uncertain');
 if(checkpoint===null||checkpoint===undefined)return uncertain.length!==0||!Array.isArray(session.messages)||session.messages.length!==0;
 if(!checkpoint||checkpoint.kind!=='a2a-turn'||checkpoint.version!==1||!safeTurnPhases.has(checkpoint.phase)||checkpoint.binding?.id!==binding.id||checkpoint.binding?.revision!==binding.revision)return true;
 if(!uncertain.length)return false;
 return uncertain.length!==1||typeof checkpoint.recoveryDraftId!=='string'||uncertain[0].id!==checkpoint.recoveryDraftId||(drafts||[]).filter(d=>d.id===checkpoint.recoveryDraftId).length!==1;
}
function assertA2aSessionSafe(store,id){
 if(blockedByStore.get(store)?.has(id)){const error=new Error('A2A 结果未知且 checkpoint 未确认，请检查远端任务');error.code='A2A_OUTCOME_UNKNOWN';error.checkpointRecorded=false;throw error;}
 let session,checkpoint;try{session=store.get(id);checkpoint=store.getCheckpoint(id);}catch{const error=new Error('A2A 会话状态无法确认，请检查本地存储和远端任务');error.code='A2A_OUTCOME_UNKNOWN';error.checkpointRecorded=false;throw error;}
 if(!session)throw Error('会话不存在');
 if(isA2aSessionUncertain(session,checkpoint)){const error=new Error('A2A 上次执行结果未知，请先检查远端任务并新建会话');error.code='A2A_OUTCOME_UNKNOWN';throw error;}
}

function bindA2aSession({store,config,sessionId,id,revision}) {
 if(typeof sessionId!=='string'||typeof id!=='string'||typeof revision!=='string'||!sessionId||!id||!revision)throw Error('A2A 会话绑定无效');
 config.resolve(id,revision);
 return store.updateWithCheckpoint(sessionId,(session,checkpoint)=>{
  if(session.engine||session.taskId||session.threadId||session.messages?.length||checkpoint)throw Error('仅空白会话可绑定 A2A 连接');
  session.engine='a2a';session.a2aBinding={id,revision};
 });
}
async function sendA2aSession({store,config,sessionId,text,signal,emit=()=>{},transportFactory=createTransport,preparedDraft,structured,allowDynamic=false}) {
 if(typeof sessionId!=='string'||!sessionId||typeof text!=='string'||(!text.trim()&&!structured?.action)||text.length>200000)throw Error('A2A 消息无效');
 assertA2aSessionSafe(store,sessionId);
 if(signal?.aborted)throw Error('任务已停止');
 const session=store.get(sessionId),binding=session?.a2aBinding;
 if(session?.engine!=='a2a'||!binding||typeof binding.id!=='string'||typeof binding.revision!=='string')throw Error('A2A 会话未绑定连接');
 if(Object.hasOwn(session,'a2uiJournal'))require('./a2ui-journal.cjs').assertJournalCatalog(session.a2uiJournal,{allowDynamic});
 const previous=store.getCheckpoint(sessionId);
 if(previous?.kind==='a2a-turn'&&['running','unknown','interrupted'].includes(previous.phase)){const error=new Error('A2A 上次执行结果未知，请先检查远端任务并新建会话');error.code='A2A_OUTCOME_UNKNOWN';throw error;}
 if(preparedDraft!==undefined&&(!preparedDraft||typeof preparedDraft.draftId!=='string'||!preparedDraft.draftId||typeof preparedDraft.snapshot!=='string'))throw Error('待发送草稿无效');
 const resolved=config.resolve(binding.id,binding.revision), transport=transportFactory(resolved);
 const {negotiate,readAgentCard}=require('./a2a-agent-card.cjs');
 const {isCatalog}=require('./a2ui-catalog.cjs');
 let negotiation={mode:'none',capabilities:{'1.0':{supportedCatalogIds:[]}}};
 if(resolved.cardUrl){try{negotiation=negotiate(await readAgentCard(resolved.cardUrl,{signal}),session.a2uiJournal?.catalogId,{allowDynamic});}catch(error){signal?.throwIfAborted();emit({type:'status',text:'Agent Card 不可用，当前仅提供文本聊天'});}config.resolve(binding.id,binding.revision);}
 if(session.a2uiJournal?.catalogId&&(!isCatalog(session.a2uiJournal.catalogId,{allowDynamic})||negotiation.catalogId!==session.a2uiJournal.catalogId))throw Error('A2UI 目录已变化或未协商，请检查连接');
 if(resolved.cardUrl&&negotiation.mode==='none')emit({type:'status',text:'代理没有共同的 A2UI 目录，当前仅提供文本聊天'});
 const outgoing=structured?prepareA2uiOutbound({sessionId,binding,journal:session.a2uiJournal,payload:structured,allowDynamic}):null;
 const journalSnapshot=JSON.stringify(session.a2uiJournal||null);
 const structuredDrafts=!!outgoing&&structured.drafts.some(item=>item.entries.length);
 let encryptedRecovery=false;if(preparedDraft){let saved;try{saved=JSON.parse(preparedDraft.snapshot);}catch{throw Error('待发送草稿无效');}encryptedRecovery=typeof saved?.a2uiDirtyEncrypted==='string'&&saved.a2uiDirtyEncrypted.length>0;}
 if((outgoing?.action||structuredDrafts||encryptedRecovery)&&(!preparedDraft||typeof preparedDraft.settle!=='function'))throw Error('A2UI 恢复草稿不可用');
 if(!outgoing&&journalHasSync(session,binding,{allowDynamic}))throw Error('当前会话包含需要同步的表单，请先同步表单状态');
 const previewAbort=new AbortController(),combinedSignal=signal?AbortSignal.any([signal,previewAbort.signal]):previewAbort.signal;let previewFailed=false;
 let dispatched=false,terminalIdentity=null;
 const trackedTransport={async *stream(input){dispatched=true;for await(const event of transport.stream(input)){if(event?.kind==='status-update'&&event.final===true&&['completed','input-required','auth-required'].includes(event.status?.state)&&typeof event.taskId==='string'&&typeof event.contextId==='string')terminalIdentity={taskId:event.taskId,contextId:event.contextId,phase:event.status.state};else if(event?.kind==='task'&&['completed','input-required','auth-required'].includes(event.status?.state)&&typeof event.id==='string'&&typeof event.contextId==='string')terminalIdentity={taskId:event.id,contextId:event.contextId,phase:event.status.state};yield event;}}};
 const unsafeId=value=>typeof value==='string'&&!!resolved.bearer&&value.includes(resolved.bearer);
 if(unsafeId(session.a2aContextId)||unsafeId(session.a2aTaskId))throw Error('A2A 任务标识无效');
 const identity={sessionId,connectionId:binding.id,revision:binding.revision};
 // runner expects one stable reference; never accept a binding from the renderer.
 const guarded={resolve(ref){if(ref!==identity)throw Error('A2A 会话绑定无效');config.resolve(binding.id,binding.revision);return trackedTransport;}};
 const authBuffer=resolved.bearer?require('./a2a-authenticated-turn-buffer.cjs').createAuthenticatedTurnBuffer({owner:JSON.stringify([sessionId,binding.id,binding.revision]),revision:binding.revision,secrets:[resolved.bearer],verifyBinding:(_owner,revision)=>{if(revision!==binding.revision)return false;try{guarded.resolve(identity);return true;}catch{return false;}}}):null;
 let pendingAuth=[],pendingAuthBytes=0,authStructured=!!structured;let pendingAction=[],pendingActionBytes=0;
 let answer='',answerLength=0,answerDirty=false,lastEmit=0,eventCount=0,committed=false,rollbackConfirmed=false,finished=false,trailingTimer;const segments=[],artifacts=new Map(),messages=new Map();
 function mayPublish(){if(finished||combinedSignal.aborted)return false;try{guarded.resolve(identity);return true;}catch{return false;}}
 function clearTrailing(){if(trailingTimer){clearTimeout(trailingTimer);trailingTimer=undefined;}}
 function flushAnswer(publish=false){if(answerDirty){answer=segments.map(item=>item.text).join('');answerDirty=false;}if(publish&&!resolved.bearer){lastEmit=Date.now();try{emit({type:'replace',text:answer});}catch{previewFailed=true;previewAbort.abort();throw Error('A2A 预览传递失败');}}}
 function refreshAnswer(){answerDirty=true;if(resolved.bearer)return;const delay=16-(Date.now()-lastEmit);if(delay<=0){clearTrailing();if(mayPublish())flushAnswer(true);}else if(!trailingTimer)trailingTimer=setTimeout(()=>{trailingTimer=undefined;if(mayPublish()&&answerDirty){try{flushAnswer(true);}catch{/* abort wakes the active run and its checkpoint path */}}},delay);}
 function addSegment(item){if(segments.length>=512)throw Error('A2A 消息片段超过限制');segments.push(item);}
 function beginArtifact(event){
  if(typeof event.artifactId!=='string'||!event.artifactId||typeof event.updateId!=='string'||!event.updateId||typeof event.append!=='boolean')throw Error('A2A artifact 更新标识无效');
  let item=artifacts.get(event.artifactId);if(!item){item={text:'',updateId:null,artifactId:event.artifactId};addSegment(item);artifacts.set(event.artifactId,item);}
  if(!event.append){answerLength-=item.text.length;item.text='';}item.updateId=event.updateId;refreshAnswer();
 }
 function beginMessage(event){
  if(typeof event.messageId!=='string'||!event.messageId||typeof event.updateId!=='string'||!event.updateId)throw Error('A2A 消息更新标识无效');
  let item=messages.get(event.messageId);if(!item){item={text:'',updateId:null};addSegment(item);messages.set(event.messageId,item);}
  answerLength-=item.text.length;item.text='';item.updateId=event.updateId;refreshAnswer();
 }
 function acceptText(event){
  if(typeof event.text!=='string')throw Error('A2A 文本事件无效');
  // Validate before changing either the rendered segments or the persisted
  // snapshot; an oversized part must not poison the unknown-outcome record.
  if(event.text.length>1000000-answerLength)throw Error('A2A 回复超过限制');
  if(event.artifactId!==undefined){
   if(typeof event.artifactId!=='string'||!event.artifactId||typeof event.updateId!=='string'||!event.updateId)throw Error('A2A artifact 更新标识无效');
   const item=artifacts.get(event.artifactId);if(!item||item.updateId!==event.updateId)throw Error('A2A artifact 更新顺序无效');
   item.text+=event.text;
  }else if(event.messageId!==undefined){const item=messages.get(event.messageId);if(!item||item.updateId!==event.updateId)throw Error('A2A 消息更新顺序无效');item.text+=event.text;}else addSegment({text:event.text});
  answerLength+=event.text.length;
  refreshAnswer();
 }
 const redact=value=>(resolved.bearer?value.split(resolved.bearer).join('[已隐藏]'):value).slice(0,1000000);
 let runningDraft,userMessage,userIndex,runningCheckpoint;
 signal?.throwIfAborted();
 store.updateWithCheckpoint(sessionId,(current,checkpoint)=>{
  if(current.engine!=='a2a'||current.a2aBinding?.id!==binding.id||current.a2aBinding?.revision!==binding.revision||JSON.stringify(checkpoint)!==JSON.stringify(previous)||JSON.stringify(current.a2uiJournal||null)!==journalSnapshot)throw Error('A2A 会话状态已变化');
  if(preparedDraft){const drafts=current.prestartDrafts;if(!Array.isArray(drafts))throw Error('恢复草稿不可用');const found=drafts.filter(d=>d?.id===preparedDraft.draftId);if(found.length!==1||JSON.stringify(found[0])!==preparedDraft.snapshot||(outgoing?.action?found[0]?.kind!=='a2ui':found[0]?.kind!=='text'||typeof found[0]?.text!=='string'||found[0].text.trim()!==text||!Array.isArray(found[0].attachments)||found[0].attachments.length)||structuredDrafts&&(typeof found[0]?.a2uiDirtyEncrypted!=='string'||!found[0].a2uiDirtyEncrypted))throw Error('待发送草稿已变更，请重新准备');const next={...found[0],status:'uncertain'};runningDraft=JSON.stringify(next);current.prestartDrafts=drafts.map(d=>d.id===preparedDraft.draftId?next:d);}
  userMessage={role:'user',content:outgoing?.action&&!text.trim()?'[A2UI 表单操作]':text,time:new Date().toISOString()};userIndex=current.messages.length;current.messages.push(userMessage);
  const next={kind:'a2a-turn',version:1,phase:'running',binding:{...binding},...(preparedDraft?{recoveryDraftId:preparedDraft.draftId}:{}),startedAt:new Date().toISOString()};runningCheckpoint=JSON.stringify(next);return next;
 });
 function rollbackUnsent(current,cp){const drafts=current.prestartDrafts,found=Array.isArray(drafts)?drafts.filter(d=>d?.id===preparedDraft.draftId):[];if(JSON.stringify(cp)!==runningCheckpoint||found.length!==1||JSON.stringify(found[0])!==runningDraft||current.messages.length!==userIndex+1||JSON.stringify(current.messages[userIndex])!==JSON.stringify(userMessage))throw Error('草稿回滚状态已变化');current.prestartDrafts=drafts.map(d=>d.id===preparedDraft.draftId?JSON.parse(preparedDraft.snapshot):d);current.messages.pop();return previous;}
 let promoted=[],promotionConflict=false;
 function pathsOverlap(a,b){
  if(a==='/'||b==='/')return true;
  if(typeof a!=='string'||typeof b!=='string'||!a.startsWith('/')||!b.startsWith('/')||/~(?![01])/.test(a)||/~(?![01])/.test(b))return true;
  const decode=p=>p.slice(1).split('/').map(x=>x.replace(/~1/g,'/').replace(/~0/g,'~'));
  const x=decode(a),y=decode(b),length=Math.min(x.length,y.length);return x.slice(0,length).every((v,i)=>v===y[i]);
 }
 function journalAllowsPromotion(journal){
  let original;try{original=JSON.parse(journalSnapshot);}catch{return false;}
  if(!original||!journal||journal.version!==original.version||journal.binding?.id!==binding.id||journal.binding?.revision!==binding.revision||journal.catalogId!==original.catalogId||!Array.isArray(journal.entries)||journal.seq!==journal.entries.length||journal.seq<original.seq)return false;
  for(let i=0;i<original.entries.length;i++)if(JSON.stringify(journal.entries[i])!==JSON.stringify(original.entries[i]))return false;
  const surface=outgoing.action.action.surfaceId,paths=outgoing.promotions.map(item=>item.updateDataModel.path);
  for(let i=original.seq;i<journal.entries.length;i++){
   const entry=journal.entries[i],m=entry?.message;if(entry?.seq!==i+1||!m||typeof m!=='object')return false;
   const keys=['createSurface','deleteSurface','updateComponents','updateDataModel'].filter(k=>Object.hasOwn(m,k));if(keys.length!==1)return false;
   const update=m[keys[0]];if(!update||typeof update.surfaceId!=='string')return false;if(update.surfaceId!==surface)continue;
   if(keys[0]!=='updateDataModel'||paths.some(path=>pathsOverlap(path,update.path??'/')))return false;
  }
  return true;
 }
 function promote(current,phase){
  if(!outgoing?.action||phase!=='completed')return true;
  const journal=current.a2uiJournal;
  if(!journalAllowsPromotion(journal)){promotionConflict=true;return false;}
  const next=structuredClone(journal);for(const message of outgoing.promotions){next.seq++;next.entries.push({seq:next.seq,message});}
  const {MAX_BYTES,MAX_ENTRIES}=require('./a2ui-journal.cjs');
  if(next.entries.length>MAX_ENTRIES||Buffer.byteLength(JSON.stringify(next),'utf8')>MAX_BYTES){promotionConflict=true;return false;}
  current.a2uiJournal=next;promoted=next.entries.slice(journal.entries.length);return true;
 }
 try{
  const result=await runA2a({registry:guarded,binding:identity,input:{text,metadata:{a2uiRendererCapabilities:negotiation.capabilities,...(outgoing?{a2uiRendererDataModel:outgoing.snapshot}:{})},...(outgoing?.action?{messages:[outgoing.action]}:{}),...(session.a2aContextId?{contextId:session.a2aContextId}:{}),...(session.a2aTaskId?{taskId:session.a2aTaskId}:{})},signal:combinedSignal,
   onEvent:async event=>{if(++eventCount>16384)throw Error('A2A 事件数量超过限制');if(eventCount%64===0)await new Promise(resolve=>setImmediate(resolve));combinedSignal.throwIfAborted();guarded.resolve(identity);if(authBuffer&&['text','a2ui'].includes(event.type)){const serialized=JSON.stringify(event);pendingAuthBytes+=Buffer.byteLength(serialized,'utf8');if(pendingAuthBytes>2*1024*1024||pendingAuth.length>=1000)throw Error('A2A 认证结果过大');pendingAuth.push(event);if(event.type==='a2ui')authStructured=true;}if(event.type==='text')acceptText(event);else if(event.type==='message-update-start')beginMessage(event);else if(event.type==='artifact-update-start')beginArtifact(event);else if(event.type==='artifact-snapshot-start'){if(!Array.isArray(event.artifactIds))throw Error('A2A artifact 快照无效');const keep=new Set(event.artifactIds);for(let i=segments.length-1;i>=0;i--){const item=segments[i];if(item.artifactId&&!keep.has(item.artifactId)){answerLength-=item.text.length;artifacts.delete(item.artifactId);segments.splice(i,1);}}refreshAnswer();}else if(event.type==='a2ui'){if(resolved.bearer){/* withheld until the authenticated turn is sealed */}else if(resolved.cardUrl&&negotiation.mode==='none'){emit({type:'status',text:'A2UI catalog unavailable; structured content skipped'});}else if(outgoing?.action||previous&&['input-required','auth-required'].includes(previous.phase)){const expected=JSON.stringify([sessionId,binding.id,binding.revision]);if(event.owner!==expected||!Array.isArray(event.messages))throw Error('A2UI 消息绑定无效');pendingActionBytes+=Buffer.byteLength(JSON.stringify(event),'utf8');if(pendingActionBytes>2*1024*1024||pendingAction.length>=1000)throw Error('A2UI 动作结果过大');pendingAction.push(event);}else{const expected=JSON.stringify([sessionId,binding.id,binding.revision]);if(event.owner!==expected||!Array.isArray(event.messages))throw Error('A2UI 消息绑定无效');let batchIndex=0;for(const message of event.messages){if(batchIndex++%4===0)await new Promise(resolve=>setImmediate(resolve));combinedSignal.throwIfAborted();guarded.resolve(identity);let item;try{item=appendA2uiMessage({store,sessionId,binding,message,catalogId:negotiation.mode==='none'?undefined:negotiation.catalogId,allowDynamic});}catch(error){if(error.code!=='A2UI_INVALID')throw error;emit({type:'status',text:'已跳过无效或超限的 A2UI 消息'});continue;}combinedSignal.throwIfAborted();guarded.resolve(identity);emit({type:'a2ui',binding:{...binding},seq:item.seq,message:item.message});}}}else if(event.type==='unsupported-part')emit({type:'status',text:'此 A2A 结果包含尚未支持的结构化内容'});},
   onState:async state=>{const badContext=unsafeId(state.contextId),badTask=unsafeId(state.taskId);if((badContext||badTask)&&state.phase!=='unknown')throw Error('A2A 任务标识无效');if(state.phase==='running')return;promoted=[];promotionConflict=false;clearTrailing();flushAnswer(mayPublish());const contextId=badContext?undefined:state.contextId,taskId=badTask?undefined:state.taskId;let verified=false,rolledBack=false,actionPending=false,actionResolved=false,authenticatedEntries=[],invalidAuthenticated=0;let sealed=[];if(authBuffer){if(['completed','input-required','auth-required'].includes(state.phase)){guarded.resolve(identity);if(authStructured){for(const event of pendingAuth)authBuffer.accept(event);sealed=authBuffer.seal({phase:state.phase,revision:binding.revision});}else{authBuffer.discard();sealed=[{type:'text',text:''}];}pendingAuth=[];}else authBuffer.discard();}let candidate;const actionEvents=['completed','input-required','auth-required'].includes(state.phase)?pendingAction:[];pendingAction=[];const batch=[...sealed.filter(item=>item.type==='a2ui'),...actionEvents].flatMap(item=>resolved.cardUrl&&negotiation.mode==='none'?[]:item.messages);if(batch.length)candidate=await require('./a2ui-journal.cjs').prepareA2uiBatch({session:store.get(sessionId),checkpoint:store.getCheckpoint(sessionId),sessionId,binding,messages:batch,catalogId:negotiation.mode==='none'?undefined:negotiation.catalogId,allowDynamic,signal:combinedSignal,checkBinding:()=>{guarded.resolve(identity);const live=store.get(sessionId),cp=store.getCheckpoint(sessionId);if(live?.engine!=='a2a'||live.a2aBinding?.id!==binding.id||live.a2aBinding?.revision!==binding.revision||JSON.stringify(cp)!==runningCheckpoint)throw Error('A2A 会话绑定或回合已变化');}});combinedSignal.throwIfAborted();guarded.resolve(identity);store.updateWithCheckpoint(sessionId,(current,cp)=>{if(cp?.kind!=='a2a-turn'||cp.phase!=='running'||current.engine!=='a2a'||current.a2aBinding?.id!==binding.id||current.a2aBinding?.revision!==binding.revision||cp.binding?.id!==binding.id||cp.binding?.revision!==binding.revision)throw Error('A2A checkpoint 状态已变化');if(state.phase==='not-started'&&preparedDraft){rolledBack=true;return rollbackUnsent(current,cp);}if(candidate){if(JSON.stringify(cp)!==candidate.baseCheckpointJson||(Object.hasOwn(current,'a2uiJournal')?JSON.stringify(current.a2uiJournal):undefined)!==candidate.baseJournalJson)throw Error('A2UI 记录在准备期间已变化');if(candidate.journalJson){current.a2uiJournal=JSON.parse(candidate.journalJson);authenticatedEntries=current.a2uiJournal.entries.slice(candidate.firstSeq-1);}invalidAuthenticated=candidate.invalid;}if(state.phase!=='not-started'&&answer&&(!authBuffer||sealed.length))current.messages.push({role:'assistant',content:redact(answer),time:new Date().toISOString(),...(state.phase==='unknown'?{interrupted:true}:{})});const promotedOk=promote(current,state.phase);if(preparedDraft&&outgoing?.action&&['input-required','auth-required'].includes(state.phase)){const drafts=current.prestartDrafts,found=Array.isArray(drafts)?drafts.filter(d=>d?.id===preparedDraft.draftId):[];if(found.length!==1||JSON.stringify(found[0])!==runningDraft)throw Error('表单草稿状态已变化');current.prestartDrafts=drafts.map(d=>{if(d.id!==preparedDraft.draftId)return d;const saved={...d,status:'backup',a2uiActionPending:state.phase};delete saved.a2uiActionCompletedConflict;delete saved.a2uiActionPendingResolved;if(taskId&&contextId)saved.a2uiActionPendingIdentity={taskId,contextId,binding:{...binding}};else delete saved.a2uiActionPendingIdentity;return saved;});actionPending=true;}if(preparedDraft&&!promotedOk&&promotionConflict&&['completed','input-required','auth-required'].includes(state.phase)){const drafts=current.prestartDrafts,found=Array.isArray(drafts)?drafts.filter(d=>d?.id===preparedDraft.draftId):[];if(found.length!==1||JSON.stringify(found[0])!==runningDraft)throw Error('表单草稿状态已变化');current.prestartDrafts=drafts.map(d=>d.id===preparedDraft.draftId?{...d,status:'backup',a2uiActionCompletedConflict:true}:d);}if(preparedDraft&&promotedOk&&!actionPending&&['completed','input-required','auth-required'].includes(state.phase)){const drafts=current.prestartDrafts,found=Array.isArray(drafts)?drafts.filter(d=>d?.id===preparedDraft.draftId):[];if(found.length===1&&JSON.stringify(found[0])===runningDraft){if(outgoing?.action||structuredDrafts||encryptedRecovery){const remaining=preparedDraft.settle(found[0]);if(remaining!==null&&(!remaining||remaining.id!==preparedDraft.draftId||remaining.kind!=='a2ui'))throw Error('表单草稿确认无效');current.prestartDrafts=remaining===null?drafts.filter(d=>d.id!==preparedDraft.draftId):drafts.map(d=>d.id===preparedDraft.draftId?remaining:d);}else current.prestartDrafts=drafts.filter(d=>d.id!==preparedDraft.draftId);verified=true;}}if(!outgoing?.action&&['completed','input-required','auth-required'].includes(state.phase)&&terminalIdentity?.phase===state.phase&&previous&&['input-required','auth-required'].includes(previous.phase)&&previous.binding?.id===binding.id&&previous.binding?.revision===binding.revision&&typeof previous.taskId==='string'&&typeof previous.contextId==='string'&&session.a2aTaskId===previous.taskId&&session.a2aContextId===previous.contextId&&terminalIdentity.taskId===previous.taskId&&terminalIdentity.contextId===previous.contextId&&taskId===previous.taskId&&contextId===previous.contextId&&Array.isArray(current.prestartDrafts)){current.prestartDrafts=current.prestartDrafts.map(d=>{const id=d?.a2uiActionPendingIdentity;if(d?.status!=='backup'||d.a2uiActionPending!==previous.phase||id?.taskId!==previous.taskId||id?.contextId!==previous.contextId||id?.binding?.id!==binding.id||id?.binding?.revision!==binding.revision)return d;if(state.phase!=='completed'){actionPending=true;return {...d,a2uiActionPending:state.phase};}const saved={...d,a2uiActionPendingResolved:true};delete saved.a2uiActionPending;delete saved.a2uiActionPendingIdentity;actionResolved=true;return saved;});}if(contextId)current.a2aContextId=contextId;if(['input-required','auth-required'].includes(state.phase)&&taskId)current.a2aTaskId=taskId;else delete current.a2aTaskId;return {...cp,phase:state.phase,contextId,taskId,finishedAt:new Date().toISOString()};});committed=true;rollbackConfirmed=rolledBack;if(verified)emit({type:'prestart-verified'});for(const item of authenticatedEntries)emit({type:'a2ui',binding:{...binding},seq:item.seq,message:item.message});if(invalidAuthenticated)emit({type:'status',text:'已跳过无效或超限的 A2UI 消息'});for(const item of promoted)emit({type:'a2ui',binding:{...binding},seq:item.seq,message:item.message});if(actionPending)emit({type:'a2ui-action-pending',phase:state.phase});if(actionResolved)emit({type:'a2ui-action-resolved'});if(promotionConflict)emit({type:'a2ui-action-conflict',message:'远端已响应，但动作结果需检查；表单状态已更新，草稿已保留，请勿直接重发。'});if(rolledBack)emit({type:'prestart-rollback',draftId:preparedDraft.draftId,kind:'text'});}
  });
  emit({type:'status',text:`A2A 状态：${result.phase}`});return result;
 }catch(error){
  if(!committed){
   if(!dispatched&&preparedDraft){try{store.updateWithCheckpoint(sessionId,rollbackUnsent);committed=true;rollbackConfirmed=true;}catch{}if(rollbackConfirmed){try{emit({type:'prestart-rollback',draftId:preparedDraft.draftId,kind:'text'});}catch{}}}
   if(!committed){let recorded=false;try{store.updateWithCheckpoint(sessionId,(current,cp)=>{if(JSON.stringify(cp)===runningCheckpoint)return {...cp,phase:'unknown',finishedAt:new Date().toISOString()};if(cp===null&&preparedDraft&&current.engine==='a2a'&&current.a2aBinding?.id===binding.id&&current.a2aBinding?.revision===binding.revision&&current.messages.length===userIndex+1&&JSON.stringify(current.messages[userIndex])===JSON.stringify(userMessage)){const drafts=current.prestartDrafts,found=Array.isArray(drafts)?drafts.filter(d=>d?.id===preparedDraft.draftId):[];if(found.length===1&&JSON.stringify(found[0])===runningDraft)return {...JSON.parse(runningCheckpoint),phase:'unknown',finishedAt:new Date().toISOString()};}throw Error('checkpoint changed');});recorded=true;}catch{}if(!recorded)blockSession(store,sessionId);const failure=new Error(previewFailed?(recorded?'A2A 预览传递失败，远端执行结果未知':'A2A 预览传递失败，远端结果未知且无法确认 checkpoint 状态'):(recorded?'A2A 结果未知，请检查远端任务':'A2A 结果未知且无法确认 checkpoint 状态'));failure.code='A2A_OUTCOME_UNKNOWN';failure.checkpointRecorded=recorded;throw failure;}
  }
  if(error?.code==='A2A_CONNECTION_CHANGED'&&rollbackConfirmed){const failure=new Error('A2A 连接已更改或删除');failure.code='A2A_CONNECTION_CHANGED';throw failure;}
  if(previewFailed){const failedCheckpoint=error?.checkpointRecorded===false;const failure=new Error(failedCheckpoint?'A2A 预览传递失败，远端结果未知且 checkpoint 写入失败':'A2A 预览传递失败，远端执行结果未知');failure.code='A2A_OUTCOME_UNKNOWN';if(failedCheckpoint)failure.checkpointRecorded=false;throw failure;}
  if(error?.code==='A2A_OUTCOME_UNKNOWN'){const failure=new Error(error.checkpointRecorded===false?'A2A 结果未知且 checkpoint 写入失败':'A2A 结果未知，请检查远端任务');failure.code='A2A_OUTCOME_UNKNOWN';if(error.checkpointRecorded===false)failure.checkpointRecorded=false;throw failure;}
  if(rollbackConfirmed)throw Error('A2A 请求尚未派发');
  const failure=new Error('A2A 结果未知，请检查远端任务');failure.code='A2A_OUTCOME_UNKNOWN';failure.checkpointRecorded=false;throw failure;
 }finally{pendingAuth=[];pendingAction=[];authBuffer?.discard();finished=true;clearTrailing();}
}
module.exports={sendA2aSession,bindA2aSession,assertA2aSessionSafe,isA2aSessionUncertain,isA2aSessionBlockedInProcess};
