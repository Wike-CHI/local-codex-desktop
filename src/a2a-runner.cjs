'use strict';
const {randomUUID}=require('node:crypto');
const {MIME}=require('./a2a-transport.cjs');
const terminal=new Set(['completed','failed','canceled','rejected']);
const resumable=new Set(['input-required','auth-required']);
const states=new Set(['submitted','working','input-required','auth-required','completed','failed','canceled','rejected','unknown']);
function identifier(value,label){if(typeof value!=='string'||!value||value.length>512)throw Error(`A2A ${label}无效`);return value;}

// onState must durably commit session and checkpoint together before returning.
// A running/unknown turn must never be automatically resent after a crash.
async function runA2a({registry,binding,input,signal,onEvent=()=>{},onState}){
 if(!registry||typeof registry.resolve!=='function'||typeof onState!=='function'||typeof onEvent!=='function')throw Error('A2A 运行依赖无效');
 const transport=registry.resolve(binding);
 let contextId=input?.contextId,taskId=input?.taskId,ended=false,prepared=false,dispatched=false,phase='unknown',snapshotPhase=null;
 if(contextId!==undefined)identifier(contextId,'contextId');if(taskId!==undefined)identifier(taskId,'taskId');
 function ids(event,required){
  const context=event.contextId,task=event.taskId;
  if(required||context!==undefined)identifier(context,'contextId');
  if(required||task!==undefined)identifier(task,'taskId');
  if(contextId&&context!==undefined&&context!==contextId)throw Error('A2A context 不匹配');
  if(taskId&&task!==undefined&&task!==taskId)throw Error('A2A task 不匹配');
  if(context!==undefined)contextId=context;if(task!==undefined)taskId=task;
 }
 function validateParts(parts){
  if(!Array.isArray(parts)||parts.length>500)throw Error('A2A parts 无效');
  for(const part of parts){
   if(!part||typeof part!=='object'||Array.isArray(part)||typeof part.kind!=='string'||!part.kind)throw Error('A2A part 无效');
   if(part.metadata!==undefined&&(!part.metadata||typeof part.metadata!=='object'||Array.isArray(part.metadata)))throw Error('A2A part metadata 无效');
   if(part.metadata?.mimeType!==undefined&&typeof part.metadata.mimeType!=='string')throw Error('A2A part MIME 无效');
   if(part.kind==='text'&&typeof part.text!=='string')throw Error('A2A 文本 part 无效');
   if(part.kind==='file'){
    const f=part.file;if(!f||typeof f!=='object'||Array.isArray(f))throw Error('A2A 文件 part 无效');
    const hasBytes=Object.hasOwn(f,'bytes'),hasUri=Object.hasOwn(f,'uri');
    if(hasBytes===hasUri||(hasBytes&&typeof f.bytes!=='string')||(hasUri&&(typeof f.uri!=='string'||!f.uri)))throw Error('A2A 文件 part 无效');
    if(hasBytes&&(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(f.bytes)||Buffer.from(f.bytes,'base64').toString('base64')!==f.bytes))throw Error('A2A 文件字节编码无效');
    if(hasUri){try{new URL(f.uri);}catch{throw Error('A2A 文件 URI 无效');}}
    if((f.name!==undefined&&typeof f.name!=='string')||(f.mimeType!==undefined&&typeof f.mimeType!=='string'))throw Error('A2A 文件元数据无效');
   }
   if(part.kind==='data'){
    if(part.metadata?.mimeType===MIME){if(!Array.isArray(part.data)||part.data.length>500||part.data.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw Error('A2UI data part 无效');}
    else if(!part.data||typeof part.data!=='object'||Array.isArray(part.data))throw Error('A2A data part 无效');
   }
  }
 }
 async function parts(parts,origin={}){
  validateParts(parts);
  for(const [partIndex,part] of parts.entries()){
   registry.resolve(binding);signal?.throwIfAborted();
   const location=origin.updateId?{...origin,partIndex}:origin;
   if(part?.kind==='text'&&typeof part.text==='string')await onEvent({type:'text',text:part.text,...location});
   else if(part?.kind==='data'&&part.metadata?.mimeType===MIME&&Array.isArray(part.data)&&part.data.length<=500)await onEvent({type:'a2ui',owner:JSON.stringify([binding.sessionId,binding.connectionId,binding.revision]),messages:structuredClone(part.data),...location});
   else {const partKind=['file','data'].includes(part.kind)?part.kind:'other';await onEvent({type:'unsupported-part',partKind,text:partKind==='file'?'暂不支持显示 A2A 文件内容':partKind==='data'?'暂不支持显示此 A2A 数据内容':'暂不支持显示此 A2A 内容',...location});}
  }
 }
 function validateMessage(value){
  if(!value||value.kind!=='message'||value.role!=='agent')throw Error('A2A 消息角色或类型无效');
  identifier(value.messageId,'messageId');ids(value,false);validateParts(value.parts);
 }
 async function message(value){
  validateMessage(value);
  const origin={messageId:value.messageId,updateId:randomUUID()};
  registry.resolve(binding);signal?.throwIfAborted();await onEvent({type:'message-update-start',...origin,partCount:value.parts.length});
  await parts(value.parts,origin);
 }
 function artifact(value){
  if(!value||typeof value.artifactId!=='string'||!value.artifactId||value.artifactId.length>512)throw Error('A2A artifact 无效');validateParts(value.parts);
 }
 async function deliverArtifact(item,{append=false,lastChunk=false,snapshot=false}={}){
  const origin={artifactId:item.artifactId,updateId:randomUUID(),append,lastChunk,snapshot};
  registry.resolve(binding);signal?.throwIfAborted();await onEvent({type:'artifact-update-start',...origin,partCount:item.parts.length});
  await parts(item.parts,origin);
 }
 try{
  signal?.throwIfAborted();await onState({phase:'running',contextId,taskId});prepared=true;
  registry.resolve(binding);signal?.throwIfAborted();dispatched=true;
  for await(const event of transport.stream({...input,signal})){
   registry.resolve(binding);signal?.throwIfAborted();
   if(ended)throw Error('A2A 终态后仍收到事件');
   if(!event||typeof event!=='object')throw Error('A2A 事件无效');
   snapshotPhase=null;
   if(event.kind==='message'){
    await message(event);ended=true;phase='completed';
   }else if(event.kind==='task'){
    const task={taskId:event.id,contextId:event.contextId};ids(task,true);
    if(!event.status||!states.has(event.status.state))throw Error('A2A 任务状态无效');
    if(event.artifacts!==undefined){if(!Array.isArray(event.artifacts)||event.artifacts.length>500)throw Error('A2A artifacts 无效');const seen=new Set();for(const item of event.artifacts){artifact(item);if(seen.has(item.artifactId))throw Error('A2A artifact ID 重复');seen.add(item.artifactId);}}
    if(event.status.message){validateMessage(event.status.message);await message(event.status.message);}
    if(event.artifacts!==undefined){registry.resolve(binding);signal?.throwIfAborted();await onEvent({type:'artifact-snapshot-start',artifactIds:event.artifacts.map(item=>item.artifactId)});}
    for(const item of event.artifacts||[])await deliverArtifact(item,{snapshot:true,lastChunk:true});
    if(terminal.has(event.status.state)){ended=true;phase=event.status.state;}
    else if(resumable.has(event.status.state))snapshotPhase=event.status.state;
   }else if(event.kind==='artifact-update'){
    ids(event,true);artifact(event.artifact);if((event.append!==undefined&&typeof event.append!=='boolean')||(event.lastChunk!==undefined&&typeof event.lastChunk!=='boolean'))throw Error('A2A artifact 无效');await deliverArtifact(event.artifact,{append:event.append===true,lastChunk:event.lastChunk===true});
   }else if(event.kind==='status-update'){
    ids(event,true);if(typeof event.final!=='boolean'||!event.status||!states.has(event.status.state))throw Error('A2A 状态更新无效');
    const state=event.status.state;
    if(event.final&&!terminal.has(state)&&!resumable.has(state))throw Error('A2A 非终结状态不能结束流');
    if(!event.final&&(terminal.has(state)||resumable.has(state)))throw Error('A2A 终态缺少 final 标记');
    if(event.status.message){validateMessage(event.status.message);await message(event.status.message);}
    if(event.final){ended=true;phase=state;}
   }else throw Error('不支持的 A2A 事件类型');
  }
  if(!ended&&snapshotPhase){ended=true;phase=snapshotPhase;}
  if(!ended)throw Error('A2A 流在最终状态前结束');
  registry.resolve(binding);await onState({phase,contextId,taskId});return {phase,contextId,taskId};
 }catch(error){
  if(dispatched){let checkpointRecorded=true;try{await onState({phase:'unknown',contextId,taskId});}catch{checkpointRecorded=false;}const failure=new Error(checkpointRecorded?'A2A 结果未知，请检查远端任务后再操作':'A2A 结果未知且 checkpoint 写入失败，请检查远端任务和本地存储');failure.code='A2A_OUTCOME_UNKNOWN';failure.checkpointRecorded=checkpointRecorded;failure.cause=error;throw failure;}
  if(prepared)await onState({phase:'not-started',contextId,taskId});
  throw error;
 }
}
module.exports={runA2a};
