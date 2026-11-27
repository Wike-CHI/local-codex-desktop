'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

function normalize(task){const p=task.worker_payload||{};return {id:task.id,goal:task.goal,criteria:p.criteria_description||'',rules:task.acceptance_criteria||[],dependencies:task.dependencies||[],priority:task.priority,autoRun:p.auto_run===true,workspace:p.workspace||'',sessionId:p.sessionId||null,status:task.status,createdAt:task.created_at,updatedAt:task.updated_at,legacyStatus:p.legacy_status||null,events:task.last_error?[{detail:task.last_error}]:[],raw:task};}
function resolveDirectory(value){if(typeof value!=='string'||!path.isAbsolute(value)||/[\x00-\x1f]/.test(value))throw new Error('任务工作区必须是本机绝对目录');const dir=fs.realpathSync.native(value);if(!fs.statSync(dir).isDirectory())throw new Error('任务工作区不是目录');return dir;}
class MaxTaskStore{
 constructor(kernel,userDataDir){this.kernel=kernel;this.legacyFile=path.join(userDataDir,'tasks.json');}
 async list(){return (await this.kernel.call('list')).map(normalize);}
 async autoQueue(excludeIds=[]){const result=await this.kernel.call('auto_queue',{exclude_ids:excludeIds});return {pending:result.pending===true,next:result.next?normalize(result.next):null};}
 async get(id){return normalize(await this.kernel.call('get',{task_id:id}));}
 async getBySession(id){const task=await this.kernel.call('find_session',{session_id:id});return task?normalize(task):null;}
 async create({goal,criteria='',rules=[],dependencies=[],priority=100,autoRun=false,timeoutSeconds=3600,parentDir,workspace,sessionId}){
  if(typeof goal!=='string'||!goal.trim()||goal.length>4000||typeof criteria!=='string'||criteria.length>8000||!Array.isArray(rules)||rules.length>30||rules.some(r=>typeof r!=='string'||!r.trim()||r.length>2000)||!Array.isArray(dependencies)||dependencies.length>30||dependencies.some(d=>typeof d!=='string'||!d.trim()||d.length>128)||new Set(dependencies).size!==dependencies.length||!Number.isInteger(priority)||priority<0||priority>1000||typeof autoRun!=='boolean'||!Number.isInteger(timeoutSeconds)||timeoutSeconds<1||timeoutSeconds>86400)throw new Error('任务目标、依赖、优先级、规则或超时设置无效');
  if((parentDir===undefined)===(workspace===undefined))throw new Error('请选择已有工作区或父目录');
  let target;if(parentDir!==undefined){const parent=resolveDirectory(parentDir);target=path.join(parent,`task-${crypto.randomUUID()}`);fs.mkdirSync(target);target=resolveDirectory(target);if(path.dirname(target)!==parent)throw new Error('新建工作区不在所选目录');}else target=resolveDirectory(workspace);
  try{return normalize(await this.kernel.call('create',{goal,workspace:target,sessionId,criteria_description:criteria,acceptance_criteria:rules,dependencies,priority,auto_run:autoRun,timeout_seconds:timeoutSeconds}));}
  catch(error){throw new Error(`MAX 任务创建结果未确认：${error.message}；会话和工作区均已保留：${target}`);}
 }
 async migrateLegacy(store){
  let old;try{old=JSON.parse(fs.readFileSync(this.legacyFile,'utf8'));}catch(error){if(error.code==='ENOENT')return;throw new Error(`旧任务记录无法读取：${error.message}`);}
  if(!Array.isArray(old))throw new Error('旧任务记录格式无效');
  for(const legacy of old){if(!legacy||typeof legacy.id!=='string'||typeof legacy.sessionId!=='string'||!legacy.sessionId||typeof legacy.workspace!=='string'||typeof legacy.goal!=='string')throw new Error('旧任务关联不完整，未删除原始记录');const session=store.get(legacy.sessionId);if(!session)throw new Error(`旧任务关联的会话不存在：${legacy.id}；原记录已保留`);
   let task=await this.kernel.call('find_legacy',{legacy_task_id:legacy.id});if(!task)task=await this.kernel.call('create',{goal:legacy.goal,workspace:legacy.workspace,sessionId:legacy.sessionId,criteria_description:legacy.criteria||legacy.acceptance||'',acceptance_criteria:[],timeout_seconds:3600,legacy_task_id:legacy.id,legacy_status:legacy.status||'unknown'});
   if(session.taskId&&session.taskId!==legacy.id&&session.taskId!==task.id)throw new Error(`旧任务会话关联冲突：${legacy.id}；原记录已保留`);
   if(session.workspace&&path.resolve(session.workspace).toLowerCase()!==path.resolve(legacy.workspace).toLowerCase())throw new Error(`旧任务工作区冲突：${legacy.id}；原记录已保留`);
   if(session.taskId!==task.id)store.update(session.id,s=>{s.taskId=task.id;s.workspace=legacy.workspace;s.workspaceExplicit=true;});
  }
 }
}
module.exports={MaxTaskStore,normalize,resolveDirectory};
