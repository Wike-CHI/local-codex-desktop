'use strict';
(() => {
 const $=id=>document.getElementById(id),records=new Map(),requests=new Map(),limit=256*1024;
 let context=null,active=null,subscribed=false;
 const current=()=>context?.getSession?.();
 const timeouts=new Map([[300000,'5 分钟'],[1800000,'30 分钟'],[7200000,'2 小时'],[0,'无超时']]);
 function refresh(){if(!context)return;const session=current(),record=records.get(session),available=!!session&&subscribed;const run=$('workspace-command-run');run.dataset.sessionId=session||'';$('workspace-command-cwd').textContent=record?(record.cwd?'命令启动目录：'+record.cwd:'请求目录（尚未确认）：'+record.requestedCwd):'工作目录：'+(context.getWorkspace?.()||'未选择');run.disabled=!available||!!active;$('workspace-command-timeout').disabled=!!active;$('workspace-command-stop').disabled=!active||active.sessionId!==session||active.stopping;$('workspace-command-status').textContent=!subscribed?'命令接口不可用':!session?'请先选择会话':active&&active.sessionId!==session?'其他会话有命令正在运行':record?.status||'等待运行';$('workspace-command-output').textContent=record?.output||'';}
 function eventHandler(event){if(!event||typeof event!=='object')return;
  if(event.type==='input-error'){$('workspace-command-status').textContent=String(event.message||'命令无效').slice(0,500);return;}
  if(event.type==='starting'){if(active||typeof event.requestId!=='string'||typeof event.sessionId!=='string')return;const sessionId=event.sessionId,record={sessionId,requestId:event.requestId,output:'',timeoutMs:event.timeoutMs,status:'正在启动'+(timeouts.has(event.timeoutMs)?' · 执行时限 '+timeouts.get(event.timeoutMs):''),starting:true,stopping:false,requestedCwd:sessionId===current()?(context.getWorkspace?.()||'未选择'):'未知',cwd:null,done:false};records.set(sessionId,record);requests.set(record.requestId,record);active=record;refresh();return;}
  const record=requests.get(event.requestId);if(!record)return;
  if(event.type==='started'){record.starting=false;if(typeof event.cwd==='string')record.cwd=event.cwd;if(active===record&&!record.stopping&&!record.stopUnconfirmed)record.status='正在运行'+(timeouts.has(record.timeoutMs)?' · 执行时限 '+timeouts.get(record.timeoutMs):'');if(record.done)requests.delete(record.requestId);refresh();return;}
  if(event.type==='start-failed'){requests.delete(record.requestId);if(active!==record)return;active=null;record.starting=false;const text=String(event.message||'未知错误').slice(0,500);record.status=record.stopping&&text.includes('已取消')?'已取消，命令未执行':'启动失败：'+text;refresh();return;}
  if(active!==record)return;
  if(event.type==='output'){const text=typeof event.text==='string'?event.text:'';record.output=(record.output+(event.stream==='stderr'?'[stderr] ':'')+text).slice(-limit);}
  else if(event.type==='truncated'){record.truncated=true;if(!record.stopping)record.status='输出已达到上限';}
  else if(event.type==='timeout'){record.timedOut=true;record.status='命令超时，正在停止';}
  else if(event.type==='done'){const code=Number.isInteger(event.exitCode)?event.exitCode:'未知';record.status=event.error?'执行失败：'+String(event.error).slice(0,500):record.timedOut?'命令已超时；后代进程可能仍在运行':event.cancelled?'PowerShell 已停止；后代进程可能仍在运行':`已结束，退出码 ${code}${event.signal?'，信号 '+String(event.signal).slice(0,100):''}`;if(event.truncated)record.status+='（输出已截断）';record.done=true;active=null;if(!record.starting)requests.delete(record.requestId);}
  if(current()===record.sessionId){const output=$('workspace-command-output'),atBottom=output.scrollHeight-output.scrollTop-output.clientHeight<40;refresh();if(atBottom)output.scrollTop=output.scrollHeight;}else refresh();
 }
 function init(opts){context=opts;if(!subscribed&&typeof window.localAI?.onWorkspaceCommand==='function'){window.localAI.onWorkspaceCommand(eventHandler);subscribed=true;}refresh();}
 $('workspace-command-stop').addEventListener('click',async event=>{if(!event.isTrusted||!active||active.sessionId!==current()||active.stopping)return;const record=active;record.stopping=true;record.stopUnconfirmed=false;record.status=record.starting?'正在停止（启动中）':'正在停止';refresh();try{const accepted=await window.localAI.cancelWorkspaceCommand(record.requestId);if(active!==record)return;if(accepted){record.status='正在停止';}else{record.stopping=false;record.stopUnconfirmed=true;record.status=record.starting?'停止未确认，命令仍在启动':'停止未确认，命令可能仍在运行';}refresh();}catch(error){if(active!==record)return;record.stopping=false;record.stopUnconfirmed=true;record.status='停止失败，命令可能仍在运行：'+String(error?.message||error).slice(0,500);refresh();}});
 $('workspace-command-clear').addEventListener('click',()=>{const record=records.get(current());if(record){record.output='';refresh();}});
 window.workspaceCommand={init,refresh};
})();
