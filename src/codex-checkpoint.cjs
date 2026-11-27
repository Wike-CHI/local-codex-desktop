'use strict';
const TOOL_TYPES=new Set(['command_execution','mcp_tool_call','file_change']);
function beginTurn({mode,target}){
 if(!['codex','local'].includes(mode)||!target||typeof target!=='object')throw Error('checkpoint 运行配置无效');
 return {version:1,kind:'desktop-turn',mode,phase:'running',target:{providerMode:target.providerMode,baseUrl:target.baseUrl,model:target.model},tools:[],startedAt:new Date().toISOString()};
}
function recordTool(checkpoint,event,secrets=[]){
 if(!checkpoint||checkpoint.kind!=='desktop-turn'||checkpoint.phase!=='running'||!event?.item||!TOOL_TYPES.has(event.item.type)||!['item.started','item.completed'].includes(event.type))return checkpoint;
 const id=event.item.id;if(typeof id!=='string'||!id||id.length>256)throw Error('工具调用缺少有效 ID，无法保存 checkpoint');
 const prior=checkpoint.tools.find(item=>item.id===id);if(prior&&prior.type!==event.item.type)throw Error('工具调用 ID 类型冲突');
 const tool={id,type:event.item.type,status:event.type==='item.started'?'started':String(event.item.status||'completed')};
 if(event.type==='item.completed'){
  const cleanString=value=>{for(const secret of secrets)if(typeof secret==='string'&&secret)value=value.split(secret).join('[已隐藏密钥]');return value;};
  const clean=value=>{if(typeof value==='string')return cleanString(value);if(Array.isArray(value))return value.map(clean);if(value&&typeof value==='object'){const entries=[];let n=0;const seen=new Set();for(const [key,item] of Object.entries(value)){let safe=cleanString(key);while(seen.has(safe))safe=`[已隐藏键-${++n}]`;seen.add(safe);entries.push([safe,clean(item)]);}return Object.fromEntries(entries);}return value;};
  const source=event.item.type==='command_execution'?(( {aggregated_output,command,...safe} )=>safe)(event.item):event.item;
  const serialized=JSON.stringify(clean(source));if(Buffer.byteLength(serialized,'utf8')<=65536)tool.item=JSON.parse(serialized);else tool.resultTruncated=true;
 }
 const tools=checkpoint.tools.filter(item=>item.id!==id);tools.push(tool);if(tools.length>1000)throw Error('工具调用数量超过 checkpoint 上限');return {...checkpoint,tools};
}
function finishTurn(checkpoint,phase){if(!checkpoint||checkpoint.kind!=='desktop-turn'||checkpoint.phase!=='running')throw Error('当前运行 checkpoint 无效');if(!['completed','incomplete','failed','cancelled'].includes(phase))throw Error('checkpoint 状态无效');return {...checkpoint,phase,finishedAt:new Date().toISOString()};}
module.exports={beginTurn,recordTool,finishTurn};
