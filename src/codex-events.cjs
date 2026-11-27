'use strict';

const sensitiveField=/(?:token|password|passwd|passphrase|secret|(?:api|access|private)[_-]?key|authorization|cookie|credential|(?:^|[_-])auth(?:$|[_-]))/i;
function redactAssignments(text) {
 // Match only the assignment prefix. Consuming non-sensitive values here
 // would hide nested assignments such as url=...?token=... from the scan.
 const prefix=/(?<![\w.-])(["']?[\w.-]+["']?)(\s*[:=]\s*)/g;
 const parts=[];let kept=0,match;
 while((match=prefix.exec(text))) {
  if(!sensitiveField.test(match[1].replace(/^["']|["']$/g,'')))continue;
  const start=prefix.lastIndex;if(start>=text.length)continue;
  let end=start;const quote=text[start];
  if(quote==='"'||quote==="'") {
   const close=text.indexOf(quote,start+1),newline=text.slice(start+1,close<0?text.length:close).search(/[\r\n]/);
   if(close>=0&&newline<0)end=close+1;
  }
  if(end===start)while(end<text.length&&!/[\s,;}]/.test(text[end]))end++;
  if(end===start)continue;
  parts.push(text.slice(kept,start),'[已隐藏]');kept=end;prefix.lastIndex=end;
 }
 return parts.length?(parts.push(text.slice(kept)),parts.join('')):text;
}
function redact(value,secrets=[]) {
 let text=String(value??'');
 for(const secret of secrets)if(typeof secret==='string'&&secret)text=text.split(secret).join('[已隐藏]');
 // A header value may contain spaces or multiple cookie pairs. Hide the
 // whole value without consuming the next line or neighbouring JSON fields.
 text=text.replace(/\b((?:set-)?cookie\s*:\s*)([^\r\n"']+)/gi,'$1[已隐藏]')
  .replace(/\b(authorization\s*[:=]\s*)((?:basic|bearer)\s+[A-Za-z0-9._~+\/-]+=*)/gi,'$1[已隐藏]');
 text=text.replace(/\b(?:sk|pk|rk|api)[-_][A-Za-z0-9_-]{12,}\b/gi,'[已隐藏]')
  .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,'$1[已隐藏]');
 return redactAssignments(text);
}
function clean(value,secrets=[]) { return redact(value,secrets).slice(0,2000); }
function mcpDetails(item,secrets) {
 let remaining=160,chars=12000;
 function visit(value,depth) {
  if(remaining--<=0||chars<=0)return '[已省略]';
  if(value===null||typeof value==='boolean'||typeof value==='number')return value;
  if(typeof value==='string'){const text=redact(value,secrets).slice(0,Math.min(chars,4000));chars-=text.length;return text;}
  if(typeof value!=='object')return '[不支持的值]';
  if(depth>=5)return '[超过深度限制]';
  if(Array.isArray(value))return value.slice(0,30).map(v=>visit(v,depth+1));
  const out=Object.create(null);for(const key of Object.keys(value).slice(0,30)){const safeKey=clean(key,secrets).slice(0,100);out[safeKey]=sensitiveField.test(key)?'[已隐藏]':visit(value[key],depth+1);if(remaining<=0||chars<=0)break;}return out;
 }
 const data=Object.create(null);if(item.arguments!==undefined)data['参数']=visit(item.arguments,0);if(item.result!==undefined)data['结果']=visit(item.result,0);
 return Object.keys(data).length?JSON.stringify(data,null,2).slice(0,16000):'';
}
function commandOutput(value,secrets=[]) {
 const text=redact(value,secrets);
 if(text.length<=2000)return text;
 // Show both the start and the most recent output, including build failures.
 // Redaction happens first so a secret spanning the excerpt boundary is hidden.
 const head=text.slice(0,400),tail=text.slice(-1500);
 return `${head}\n… 已省略 ${text.length-head.length-tail.length} 字符 …\n${tail}`;
}
function fileChanges(changes,secrets) {
 const entries=Array.isArray(changes)?changes:[], labels={add:'新增',update:'修改',delete:'删除'}, lines=[];
 for(const change of entries.slice(0,100)){
  if(lines.length>=20)break;
  if(!change||typeof change.path!=='string'||!change.path||!Object.hasOwn(labels,change.kind))continue;
  // Paths are display-only: escape controls so one path cannot impersonate rows.
  const redacted=clean(change.path,secrets).replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,c=>`\\u${c.charCodeAt(0).toString(16).padStart(4,'0')}`);
  lines.push(`${labels[change.kind]} · ${redacted.length>160?redacted.slice(0,160)+'…':redacted}`);
 }
 const omitted=entries.length-lines.length;
 return [`${entries.length} 项文件变更`,...lines,...(omitted?[`另有 ${omitted} 项未显示`]:[])].join('\n');
}
function createCodexEvents(emit,{secrets=[],turnId='turn'}={}) {
 const seen=new Map();
 function publish(item){const key=item.id, serialized=JSON.stringify(item);if(seen.get(key)===serialized)return;seen.set(key,serialized);emit(item);}
 return event=>{
  if(event?.type==='turn.completed'){
   const usage={};for(const key of ['input_tokens','cached_input_tokens','cache_write_input_tokens','output_tokens','reasoning_output_tokens'])if(Number.isSafeInteger(event.usage?.[key])&&event.usage[key]>=0)usage[key]=event.usage[key];
   if(Object.keys(usage).length)publish({id:`${turnId}:usage`,kind:'usage',phase:'completed',usage});return;
  }
  if(!['item.started','item.updated','item.completed'].includes(event?.type))return;
  const item=event.item;if(!item||typeof item.id!=='string'||!['reasoning','web_search','todo_list','error','command_execution','mcp_tool_call','file_change'].includes(item.type))return;
  const phase=event.type.slice(5);const result={id:`${turnId}:${item.id.slice(0,200)}`,kind:item.type,phase};
  if(item.type==='reasoning')result.text=clean(item.text,secrets);
  else if(item.type==='web_search')result.text=clean(item.query,secrets);
  else if(item.type==='error')result.text=clean(item.message,secrets);
  else if(item.type==='command_execution'){result.command=clean(item.command,secrets);result.text=commandOutput(item.aggregated_output,secrets);}
  else if(item.type==='mcp_tool_call'){result.text=clean([item.server,item.tool].filter(Boolean).join(' / '),secrets);if(item.status==='failed'&&typeof item.error?.message==='string')result.errorText=clean(item.error.message,secrets);const detail=mcpDetails(item,secrets);if(detail)result.detail=detail;}
  else if(item.type==='file_change')result.text=fileChanges(item.changes,secrets);
  else if(item.type==='todo_list')result.items=(Array.isArray(item.items)?item.items:[]).slice(0,30).map(x=>({text:clean(x?.text,secrets).slice(0,300),completed:x?.completed===true}));
  if(typeof item.status==='string')result.status=clean(item.status,secrets).slice(0,40);
  if(item.type==='command_execution' && Number.isSafeInteger(item.exit_code))result.exit_code=item.exit_code;
  publish(result);
 };
}
module.exports={createCodexEvents,clean};
