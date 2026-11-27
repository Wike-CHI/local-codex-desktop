'use strict';

// These checks are deliberately separate from dispatch: callers must still
// verify the live connection and transaction before any remote operation.
const {prepareA2uiOutbound}=require('./a2ui-outbound.cjs');
const allowedKeys=(value,required,optional=[])=>{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const keys=Object.keys(value);return required.every(k=>Object.hasOwn(value,k))&&keys.every(k=>required.includes(k)||optional.includes(k));
};
function validateStructuredRequest({sessionId,session,config,payload,allowDynamic=false}){
 if(typeof sessionId!=='string'||!sessionId||!session||session.engine!=='a2a'||!session.a2aBinding||!config||typeof config.resolve!=='function')throw Error('A2UI 会话绑定无效');
 if(!allowedKeys(payload,['seq','binding','model','drafts'],['action','submitted'])||!allowedKeys(payload.binding,['id','revision']))throw Error('A2UI 请求格式无效');
 const binding=session.a2aBinding;
 if(payload.binding.id!==binding.id||payload.binding.revision!==binding.revision)throw Error('A2UI 会话绑定已变化');
 if(!Number.isSafeInteger(payload.seq)||payload.seq<0||!Array.isArray(payload.drafts)||payload.drafts.length>16)throw Error('A2UI 请求格式无效');
 if(!allowedKeys(payload.model,['version','surfaces'])||payload.model.version!=='1.0'||!payload.model.surfaces||typeof payload.model.surfaces!=='object'||Array.isArray(payload.model.surfaces))throw Error('A2UI 数据模型无效');
 if(payload.action!==undefined&&!allowedKeys(payload.action,['surfaceId','sourceComponentId','name','timestamp','context'],['userMessage',...(allowDynamic?['instanceScope']:[])]))throw Error('A2UI 动作无效');
 if(payload.submitted!==undefined&&!allowedKeys(payload.submitted,['surfaceId','generation','entries']))throw Error('A2UI 提交快照无效');
 if((payload.action===undefined)!==(payload.submitted===undefined))throw Error('A2UI 提交快照无效');
 for(const draft of payload.drafts)if(!allowedKeys(draft,['surfaceId','generation','entries']))throw Error('A2UI 草稿无效');
 let encoded;try{encoded=JSON.stringify(payload);}catch{throw Error('A2UI 请求格式无效');}
 if(typeof encoded!=='string'||Buffer.byteLength(encoded,'utf8')>512*1024)throw Error('A2UI 请求过大');
 const copy=JSON.parse(encoded);
 // Resolve from the privileged session binding, never from renderer routing.
 config.resolve(binding.id,binding.revision);
 const prepared=prepareA2uiOutbound({sessionId,binding,journal:session.a2uiJournal,payload:copy,allowDynamic});
 const dirty=copy.drafts.map(({surfaceId,generation,entries})=>[surfaceId,[[generation,entries]]]);
 const submitted=copy.submitted?[[copy.submitted.surfaceId,[[copy.submitted.generation,copy.submitted.entries]]]]:undefined;
 return {structured:copy,dirty,submitted,hasAction:!!prepared.action};
}
module.exports={validateStructuredRequest};
