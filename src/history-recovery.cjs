'use strict';
// Conservative character budget, not a tokenizer. It reserves space for the
// current prompt, image inputs, protocol/tool definitions and model output.
function recoveryHistory(messages,{context,promptChars=0,imageCount=0}={}) {
  const prior=messages.slice(0,-1).filter(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string');
  const maxChars=Number.isSafeInteger(context)&&context>0
    ? Math.max(0,Math.min(500000,Math.floor(Math.max(0,context-8192-imageCount*4096)*0.5)-promptChars))
    : Math.max(0,16000-promptChars);
  const turns=[];let turn=[];
  for(const message of prior){if(message.role==='user'&&turn.length){turns.push(turn);turn=[];}turn.push(message);}
  if(turn.length)turns.push(turn);
  const parts=[];let used=0,kept=0;
  for(let i=turns.length-1;i>=0;i--){const t=turns[i];if(t[0].role!=='user')continue;const group=t.map(m=>`[${m.role==='user'?'用户':'助手'}]\n${m.content}`);const size=group.reduce((sum,x)=>sum+x.length,0);if(used+size>maxChars)break;parts.unshift(...group);used+=size;kept+=t.length;}
  return {parts,omitted:prior.length-kept};
}
module.exports={recoveryHistory};
