'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const transitions={pending:['running','cancelled'],running:['awaiting_review','failed','cancelled','interrupted'],awaiting_review:['running','verified','cancelled'],failed:['running','cancelled'],cancelled:['running'],interrupted:['running','cancelled'],verified:['running']};
function directory(value,label){
  if(typeof value!=='string'||!value||!path.isAbsolute(value)||/[\x00-\x1f]/.test(value))throw new Error(`${label}必须是本机绝对目录`);
  const resolved=fs.realpathSync.native(value);if(!fs.statSync(resolved).isDirectory())throw new Error(`${label}不是目录`);return resolved;
}
function text(value,label,max,required=false){if(typeof value!=='string'||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)||required&&!value.trim())throw new Error(`${label}无效`);return value.trim();}
function clone(value){return structuredClone(value);}
class TaskStore{
  constructor(dir){this.file=path.join(dir,'tasks.json');fs.mkdirSync(dir,{recursive:true});this.tasks=this.read();let changed=false;for(const task of this.tasks)if(task.status==='running'){task.status='interrupted';task.updatedAt=new Date().toISOString();task.events.push({type:'interrupted',time:task.updatedAt,detail:'应用重启，之前的执行已中断'});changed=true;}if(changed)this.write();}
  read(){try{const value=JSON.parse(fs.readFileSync(this.file,'utf8'));if(!Array.isArray(value)||value.some(t=>!t||!uuid.test(t.id)||typeof t.goal!=='string'||typeof t.workspace!=='string'||!Object.hasOwn(transitions,t.status)||!Array.isArray(t.events)))throw new Error('任务数据格式无效');return value;}catch(e){if(e.code==='ENOENT')return [];throw new Error(`任务数据无法读取：${e.message}`);}}
  write(){const temp=`${this.file}.${crypto.randomUUID()}.tmp`;try{fs.writeFileSync(temp,JSON.stringify(this.tasks,null,2),{encoding:'utf8',mode:0o600});fs.renameSync(temp,this.file);}finally{try{fs.unlinkSync(temp);}catch{}}}
  list(){return clone([...this.tasks].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));}
  get(id){if(typeof id!=='string'||!uuid.test(id))throw new Error('无效的任务 ID');const item=this.tasks.find(t=>t.id===id);return item?clone(item):null;}
  create({goal,parentDir,workspace,sessionId,acceptance='',criteria}={}){
    goal=text(goal,'任务目标',8000,true);acceptance=text(criteria??acceptance,'验收说明',8000);
    if((parentDir===undefined)===(workspace===undefined))throw new Error('请选择现有工作区或新建工作区的父目录');
    if(sessionId!==undefined&&(typeof sessionId!=='string'||!uuid.test(sessionId)))throw new Error('会话 ID 无效');
    if(sessionId&&this.tasks.some(t=>t.sessionId===sessionId))throw new Error('会话已经关联任务');
    const id=crypto.randomUUID();let target;
    if(parentDir!==undefined){const parent=directory(parentDir,'父目录');target=path.join(parent,`task-${id}`);fs.mkdirSync(target);const resolved=directory(target,'工作区');if(path.dirname(resolved)!==parent)throw new Error('创建的工作区不在所选父目录中');target=resolved;}
    else target=directory(workspace,'工作区');
    const now=new Date().toISOString();const task={id,goal,acceptance,criteria:acceptance,workspace:target,sessionId:sessionId||null,status:'pending',createdAt:now,updatedAt:now,events:[{type:'created',time:now,detail:'任务已创建'}]};
    this.tasks.push(task);try{this.write();}catch(e){this.tasks.pop();throw e;}return clone(task);
  }
  bindSession(id,sessionId){if(typeof sessionId!=='string'||!uuid.test(sessionId))throw new Error('会话 ID 无效');const task=this.tasks.find(t=>t.id===id);if(!task)throw new Error('任务不存在');if(task.sessionId&&task.sessionId!==sessionId)throw new Error('任务已经关联会话');if(this.tasks.some(t=>t.id!==id&&t.sessionId===sessionId))throw new Error('会话已经关联任务');if(task.sessionId===sessionId)return clone(task);const before=clone(task);task.sessionId=sessionId;task.updatedAt=new Date().toISOString();task.events.push({type:'session_bound',time:task.updatedAt,detail:'会话已关联'});try{this.write();}catch(e){Object.assign(task,before);throw e;}return clone(task);}
  transition(id,status,detail=''){const task=this.tasks.find(t=>t.id===id);if(!task)throw new Error('任务不存在');if(!Object.hasOwn(transitions,status)||!transitions[task.status].includes(status))throw new Error(`不允许从 ${task.status} 变更为 ${status}`);detail=text(detail,'事件说明',2000);const before=clone(task);task.status=status;task.updatedAt=new Date().toISOString();task.events.push({type:status,time:task.updatedAt,detail});try{this.write();}catch(e){Object.assign(task,before);throw e;}return clone(task);}
  remove(id){const index=this.tasks.findIndex(t=>t.id===id);if(index<0)throw new Error('任务不存在');if(this.tasks[index].status==='running')throw new Error('请先停止任务');const [item]=this.tasks.splice(index,1);try{this.write();}catch(e){this.tasks.splice(index,0,item);throw e;}}
}
module.exports={TaskStore};
