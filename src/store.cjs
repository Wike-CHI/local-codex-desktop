'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {validateEndpoint}=require('./model-endpoint.cjs');
const {CheckpointStore}=require('./checkpoint-store.cjs');
const {SDK_DEFAULTS,mergeSdkSettings}=require('./sdk-settings.cjs');
function chatOutputLimit(raw){if(raw===undefined)return undefined;if(raw===0||raw==='0'||raw===''||raw===null)return 0;const n=typeof raw==='number'?raw:(typeof raw==='string'&&/^\d+$/.test(raw)?Number(raw):NaN);if(!Number.isSafeInteger(n)||n<512||n>262144)throw new Error('直接聊天输出上限必须为空或 512–262144 的整数');return n;}

class Store {
  constructor(dir) { this.dir = dir; fs.mkdirSync(dir, { recursive: true }); this.file = path.join(dir, 'sessions.json'); this.settingsFile = path.join(dir, 'settings.json'); this.checkpoints=new CheckpointStore(dir);try{if(!this.checkpoints.isMigrated())this.checkpoints.importLegacy(this.read(this.file,[]));}catch(error){this.checkpoints.close();throw error;} }
  read(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`本地数据无法读取：${error.message}`); } }
  write(file, data) { const temp = `${file}.${crypto.randomUUID()}.tmp`; try { fs.writeFileSync(temp, JSON.stringify(data, null, 2), { encoding:'utf8', mode:0o600 }); fs.renameSync(temp, file); } finally { try { fs.unlinkSync(temp); } catch (_) {} } }
  sessions() { return this.checkpoints.list().map(row=>row.session); }
  list() { return this.sessions().map(({messages, sdkEvents, prestartDrafts, a2uiJournal, a2uiDynamicLeases, ...session}) => ({...session, messageCount:messages.length})).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)); }
  get(id) { return this.checkpoints.load(id)?.session || null; }
  create() { const now = new Date().toISOString(); const session = {id:crypto.randomUUID(), title:'新会话', createdAt:now, updatedAt:now, messages:[], threadId:null}; this.checkpoints.commit(session.id,{session,checkpoint:null},0); return session; }
  update(id, fn) { return this.updateWithCheckpoint(id,(session)=>{fn(session);}); }
  updateWithCheckpoint(id,fn) { const row=this.checkpoints.load(id);if(!row)throw new Error('会话不存在');const next=fn(row.session,row.checkpoint);if(next!==undefined)row.checkpoint=next;row.session.updatedAt=new Date().toISOString();this.checkpoints.commit(id,{session:row.session,checkpoint:row.checkpoint},row.revision);return row.session; }
  getCheckpoint(id) { return this.checkpoints.load(id)?.checkpoint ?? null; }
  remove(id) { this.checkpoints.delete(id); }
  close() { if(this.checkpoints){this.checkpoints.close();this.checkpoints=null;} }
  settings() { return {...{baseUrl:'http://127.0.0.1:1235/v1',providerMode:'local',model:'qwen3.5-9b-the-defiant-fable-uncensored-heretic-neo-imatrix-max-mtp',workspace:process.env.USERPROFILE || process.cwd(),workspaceExplicit:false,mode:'codex',sandbox:'read-only',contextWindow:0,chatMaxOutputTokens:0},...SDK_DEFAULTS,...this.read(this.settingsFile,{})}; }
  saveSettings(input,{validateOnly=false,selectedAdditionalDirectories=[]}={}) { const existing=this.settings(); const next=mergeSdkSettings({...existing},input,{selectedAdditionalDirectories});const chatLimit=chatOutputLimit(input.chatMaxOutputTokens);if(chatLimit!==undefined)next.chatMaxOutputTokens=chatLimit; for(const key of ['baseUrl','providerMode','model','workspace','mode','sandbox']) if(typeof input[key]==='string') next[key]=input[key];if(typeof input.workspaceExplicit==='boolean')next.workspaceExplicit=input.workspaceExplicit; const targetChanged=next.baseUrl!==existing.baseUrl||next.model!==existing.model||next.providerMode!==existing.providerMode;if(targetChanged&&input.contextWindowExplicit!==true)next.contextWindow=0;else if(input.contextWindow!==undefined){const raw=input.contextWindow;if(raw===0||raw==='0'||raw===''||raw===null)next.contextWindow=0;else{const n=typeof raw==='number'?raw:(typeof raw==='string'&&/^\d+$/.test(raw)?Number(raw):NaN);if(!Number.isSafeInteger(n)||n<4096||n>1048576)throw new Error('上下文窗口必须为空或 4096–1048576 的整数');next.contextWindow=n;}} next.baseUrl=validateEndpoint(next.baseUrl,next.providerMode); if(!next.model.trim()) throw new Error('模型名称不能为空'); if(!fs.existsSync(next.workspace) || !fs.statSync(next.workspace).isDirectory()) throw new Error('工作区目录不存在'); if(!['codex','local'].includes(next.mode)) throw new Error('无效的模式'); if(!['read-only','workspace-write','danger-full-access'].includes(next.sandbox)) throw new Error('无效的工作区权限'); if(!validateOnly)this.write(this.settingsFile,next); return next; }
}
module.exports={Store};
