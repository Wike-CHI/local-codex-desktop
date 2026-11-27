'use strict';
const {recordTool}=require('./codex-checkpoint.cjs');
const toolTypes=new Set(['command_execution','mcp_tool_call','file_change']);
function saveSdkEvent(store,id,event,item,secrets=[]){
 const toolEvent=['item.started','item.completed'].includes(event?.type)&&toolTypes.has(event?.item?.type);
 if(!item&&!toolEvent)return;
 store.updateWithCheckpoint(id,(session,checkpoint)=>{
  if(item){const saved={...item};if(saved.kind==='command_execution'){delete saved.text;delete saved.command;}if(saved.kind==='mcp_tool_call'){delete saved.errorText;delete saved.detail;}
   const list=Array.isArray(session.sdkEvents)?session.sdkEvents:[];const index=list.findIndex(x=>x.id===saved.id);if(index>=0)list[index]=saved;else list.push(saved);session.sdkEvents=list.slice(-100);}
  return toolEvent?recordTool(checkpoint,event,secrets):checkpoint;
 });
}
module.exports={saveSdkEvent};
