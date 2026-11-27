'use strict';

// This is only a transient view of one upstream response. It is never a
// substitute for the SDK's completed agent_message or checkpoint state.
function createResponsesPreview(emit) {
  const messages = new Set();
  let active = null, text = '', timer=null, pending=false;
  const flush=()=>{if(timer){clearTimeout(timer);timer=null;}if(pending){pending=false;emit(text);}};
  function clear(){if(active!==null){flush();active=null;text='';emit('');}}
  return {
    accept(event){
      if(event?.type==='response.output_item.added' && event.item?.type==='message' && event.item.role==='assistant' && typeof event.item.id==='string') messages.add(event.item.id);
      else if(event?.type==='response.output_text.delta' && messages.has(event.item_id) && typeof event.delta==='string'){
        if(active!==event.item_id){clear();active=event.item_id;text='';}
        const first=!text; text=(text+event.delta).slice(0,100000);
        if(first)emit(text);else if(!pending){pending=true;timer=setTimeout(flush,60);timer.unref?.();}
      } else if(event?.type==='response.output_item.done' && event.item?.id===active) clear();
      else if(['response.completed','response.failed','response.incomplete','error'].includes(event?.type)) clear();
    },
    close:clear,
  };
}
module.exports={createResponsesPreview};
