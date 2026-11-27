'use strict';
(() => {
  const api=window.localAI, byId=id=>document.getElementById(id);
  const list=byId('task-list'), dialog=byId('task-dialog'), form=byId('task-form');
  const labels={pending:'待开始',ready:'已就绪',leased:'已领取',running:'执行中',verifying:'核验中',succeeded:'内核核验通过',failed:'失败',blocked:'已阻塞',waiting_approval:'等待授权',cancelled:'已取消',retry_wait:'等待重试',awaiting_review:'待验收',verified:'已验收',interrupted:'已中断'};
  let tasks=[], selected=null, selectedSession=null;
  const el=(tag,cls,text)=>{const item=document.createElement(tag);if(cls)item.className=cls;if(text!==undefined)item.textContent=text;return item;};
  function error(message){byId('task-error').textContent=message||'';}
  function showError(err){const message=String(err?.message||err||'操作失败');if(dialog.open)error(message);else{const toast=byId('toast');toast.textContent=message;toast.classList.add('visible');setTimeout(()=>toast.classList.remove('visible'),5000);}}
  function dispatch(task){if(!window.dispatchEvent(new CustomEvent('task-selected',{detail:{task},cancelable:true})))return;if(task?.sessionId)return;selected=task||null;selectedSession=null;render();}
  function render(){
    list.replaceChildren();byId('task-count').textContent=tasks.length>=1000?'最近 1000 项':String(tasks.length).padStart(2,'0');
    if(!tasks.length)list.append(el('p','task-empty','还没有任务'));
    for(const task of tasks){const button=el('button','task-item'+(selected?.id===task.id?' active':''));button.type='button';button.title=task.goal||'任务';button.append(el('span','task-item-goal',task.goal||'未命名任务'),el('span','task-item-status',labels[task.status]||task.status||'待开始'));button.addEventListener('click',()=>dispatch(task));list.append(button);}
    const summary=byId('task-summary');summary.classList.toggle('hidden',!selected);if(!selected)return;
    byId('task-summary-goal').textContent=selected.goal||'未命名任务';
    byId('task-summary-status').textContent=labels[selected.status]||selected.status||'待开始';
    const workspace=selected.workspace||selected.workspacePath||'';byId('task-summary-workspace').textContent=workspace?'工作区：'+workspace:'未设置工作区';byId('task-summary-workspace').title=workspace;
    byId('task-summary-criteria').textContent=(selected.criteria?'验收说明：'+selected.criteria:'尚未填写验收说明')+(selected.autoRun?' · 就绪后自动运行':'')+(selected.legacyStatus?` · 旧记录状态：${selected.legacyStatus}（不代表 MAX 已验证）`:'');
    const dependencies=Array.isArray(selected.dependencies)?selected.dependencies:[];byId('task-summary-dependencies').textContent=dependencies.length?'前置任务：'+dependencies.map(id=>{const task=tasks.find(item=>item.id===id);return task?`${task.goal}（${labels[task.status]||task.status}）`:id+'（未显示）';}).join('、'):'无前置任务';
    const events=Array.isArray(selected.events)?selected.events:[],last=events.at(-1);
    const eventText=typeof last==='string'?last:last?.detail||last?.message||last?.text||last?.summary||last?.type||'';
    byId('task-summary-event').textContent=(eventText?'最近记录：'+eventText:'尚无事件记录')+(selected.deadlineAt?' · 执行截止：'+new Date(selected.deadlineAt).toLocaleString('zh-CN'):'');
    const finish=byId('task-finish');finish.disabled=selected.status!=='running';finish.title=finish.disabled?'仅执行中的任务可以结束并核验':'结束当前执行并由 MAX 核验';
    byId('task-retry').disabled=!['failed','blocked','retry_wait'].includes(selected.status);
    byId('task-cancel').disabled=['succeeded','cancelled'].includes(selected.status);
    const verify=byId('task-verify');verify.disabled=!['succeeded','failed','cancelled','blocked','awaiting_review','verified'].includes(selected.status);verify.title=verify.disabled?'完成或停止后可记录人工检查':'记录人工检查，不更改内核状态';
  }
  async function refresh(){try{const result=await api.listTasks();tasks=Array.isArray(result)?result:result?.tasks||[];selected=(selectedSession?tasks.find(task=>task.sessionId===selectedSession):tasks.find(task=>task.id===selected?.id))||null;render();return tasks;}catch(e){showError(e);throw e;}}
  function selectBySession(sessionId){selectedSession=sessionId;selected=tasks.find(task=>task.sessionId===sessionId)||null;render();}
  byId('task-create-open').addEventListener('click',()=>{form.reset();error('');const select=byId('task-dependencies');select.replaceChildren();for(const task of tasks){const option=el('option',null,`${task.goal}（${labels[task.status]||task.status}）`);option.value=task.id;select.append(option);}renderMode();dialog.showModal();byId('task-goal').focus();});
  for(const id of ['task-dialog-close','task-dialog-cancel'])byId(id).addEventListener('click',()=>dialog.close());
  function renderMode(){const existing=form.elements.workspaceMode.value==='existing';byId('task-directory-label').textContent=existing?'已有工作区':'工作区父目录';byId('task-directory-help').textContent=existing?'任务将在选定的现有目录中工作。':'将自动在选定目录下创建独立的任务文件夹。';}
  form.elements.workspaceMode.addEventListener('change',()=>{form.elements.parentPath.value='';renderMode();});
  byId('task-directory-choose').addEventListener('click',async()=>{try{const result=await api.chooseTaskDirectory();const path=typeof result==='string'?result:result?.path;if(path)form.elements.parentPath.value=path;}catch(e){showError(e);}});
  form.addEventListener('submit',async event=>{event.preventDefault();const button=byId('task-submit');button.disabled=true;error('');try{const rules=form.elements.rules.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);if(rules.some(rule=>rule!=='worker_ok'&&!/^(file_exists|output_key|output_equals|regex):.+/.test(rule)))throw new Error('机器核验规则格式无效');const dependencies=Array.from(form.elements.dependencies.selectedOptions,option=>option.value);const task=await api.createTask({goal:form.elements.goal.value.trim(),criteria:form.elements.criteria.value.trim(),rules,dependencies,priority:Number(form.elements.priority.value),autoRun:form.elements.autoRun.checked,timeoutSeconds:Number(form.elements.timeoutSeconds.value),workspaceMode:form.elements.workspaceMode.value,parentPath:form.elements.parentPath.value});await refresh();dialog.close();dispatch(task?.task||task);}catch(e){showError(e);}finally{button.disabled=false;}});
  byId('task-finish').addEventListener('click',async()=>{if(!selected||selected.status!=='running'||!confirm('结束本任务的执行并交给 MAX 核验？'))return;const button=byId('task-finish');button.disabled=true;try{await api.finishTask(selected.id);await refresh();}catch(e){showError(e);render();}});
  byId('task-retry').addEventListener('click',async()=>{if(!selected||byId('task-retry').disabled||!confirm('准备重试此任务？之前的文件修改或外部操作可能已经发生。'))return;try{const task=await api.retryTask(selected.id);await refresh();showError(task.autoRun&&task.status==='ready'?'已准备重试，就绪后将自动执行':'已记录重试确认，请发送消息开始新的执行；如仍未就绪，请查看任务状态');}catch(e){showError(e);}});
  byId('task-cancel').addEventListener('click',async()=>{if(!selected||byId('task-cancel').disabled||!confirm('取消此任务？已产生的修改不会自动撤销。'))return;try{await api.cancelTask(selected.id);await refresh();}catch(e){showError(e);}});
  byId('task-verify').addEventListener('click',async()=>{if(!selected||byId('task-verify').disabled)return;const note=prompt('记录人工检查意见（可留空）；该记录不会改变内核状态。','');if(note===null)return;const button=byId('task-verify');button.disabled=true;try{await api.reviewTask(selected.id,note);await refresh();}catch(e){showError(e);render();}});
  const traceDialog=byId('task-trace-dialog');byId('task-trace-close').addEventListener('click',()=>traceDialog.close());
  byId('task-trace').addEventListener('click',async()=>{if(!selected)return;const button=byId('task-trace');button.disabled=true;try{const trace=await api.taskTrace(selected.id);const value={task_id:trace?.task_id??'未知',status:trace?.status??'未知',attempts:trace?.attempts??'未知',verification:trace?.verification??trace?.chain?.find(item=>item.kind==='verification')??'未知',chain:trace?.chain??'未知',exports:trace?.exports??'未知',budget:trace?.budget??'未知',events:trace?.events??'未知'};byId('task-trace-content').textContent=JSON.stringify(value,null,2);byId('aer-retry-result').textContent='';traceDialog.showModal();}catch(e){showError(e);}finally{button.disabled=false;}});
  byId('aer-retry').addEventListener('click',async()=>{const button=byId('aer-retry');button.disabled=true;try{const result=await api.retryAer();byId('aer-retry-result').textContent=JSON.stringify(result,null,2);}catch(e){byId('aer-retry-result').textContent=String(e?.message||e);}finally{button.disabled=false;}});
  window.taskUI={refresh,selectBySession};
  if(api?.listTasks)refresh().catch(()=>{});
})();
