'use strict';
// Only for application-controlled actions with stable IDs.
// The caller must bind each signature to its exact action and inputs. This cannot intercept Codex SDK tools.
async function runControlled({store,sessionId,initialSession,steps,onCommitted=()=>{}}){
 if(!store||typeof store.load!=='function'||typeof store.commit!=='function'||!Array.isArray(steps)||!steps.length)throw Error('受控恢复配置无效');
 const ids=new Set();for(const step of steps){if(!step||typeof step.id!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(step.id)||['__proto__','constructor','prototype'].includes(step.id)||ids.has(step.id)||typeof step.signature!=='string'||!step.signature||step.signature.length>512||typeof step.run!=='function'||typeof step.apply!=='function')throw Error('受控步骤无效');ids.add(step.id);}
 const plan=steps.map(({id,signature})=>({id,signature}));let saved=store.load(sessionId);
 if(!saved){if(!initialSession||initialSession.id!==sessionId)throw Error('会话不存在');const cp={kind:'controlled-v1',status:'running',plan,steps:{}};const revision=store.commit(sessionId,{session:initialSession,checkpoint:cp},0);saved={session:initialSession,checkpoint:cp,revision};}
 let {session,checkpoint,revision}=saved;
 if(!checkpoint||checkpoint.kind!=='controlled-v1'||!checkpoint.steps||typeof checkpoint.steps!=='object'||JSON.stringify(checkpoint.plan)!==JSON.stringify(plan))throw Error('checkpoint 类型或步骤定义无效');
 for(const [id,entry] of Object.entries(checkpoint.steps)){const step=steps.find(s=>s.id===id);if(!step||step.signature!==entry.signature)throw Error('恢复步骤定义不匹配');if(entry.status==='started')throw Error(`步骤 ${id} 结果未知，禁止自动重放`);if(entry.status!=='completed')throw Error('checkpoint 状态无效');}
 if(checkpoint.status==='completed')return {session,checkpoint,revision};
 if(checkpoint.status!=='running')throw Error('checkpoint 状态无效');
 for(const step of steps){
  if(checkpoint.steps[step.id]?.status==='completed')continue;
  checkpoint={...checkpoint,steps:{...checkpoint.steps,[step.id]:{status:'started',signature:step.signature}}};
  revision=store.commit(sessionId,{session,checkpoint},revision);
  const output=await step.run();
  if(JSON.stringify(output)===undefined)throw Error('步骤输出不可保存');
  const nextSession=step.apply(structuredClone(session),structuredClone(output));
  if(!nextSession||nextSession.id!==sessionId)throw Error('步骤返回无效会话');
  checkpoint={...checkpoint,steps:{...checkpoint.steps,[step.id]:{status:'completed',signature:step.signature,result:output}}};
  revision=store.commit(sessionId,{session:nextSession,checkpoint},revision);session=nextSession;
  await onCommitted({stepId:step.id,session,checkpoint,revision});
 }
 checkpoint={...checkpoint,status:'completed'};revision=store.commit(sessionId,{session,checkpoint},revision);
 return {session,checkpoint,revision};
}
module.exports={runControlled};
