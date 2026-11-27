'use strict';

/**
 * Prepare the local-chat history within a UTF-16 character budget.
 * The caller must reserve the serialized content of current attachments via
 * currentAttachmentChars; visual-token and protocol overhead require their own
 * conservative reservation. The function never reads or mutates files/messages.
 */
function isCompletedAssistant(message){return message?.role==='assistant'&&!message.interrupted&&message.finishReason!=='length';}
function budgetMessages(messages, { maxChars, currentAttachmentChars = 0, attachmentCost, measureMessage } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('聊天消息不能为空');
  if (!Number.isSafeInteger(maxChars) || maxChars <= 0) throw new Error('上下文字符预算必须是正整数');
  if (!Number.isSafeInteger(currentAttachmentChars) || currentAttachmentChars < 0) throw new Error('附件字符预算无效');
  for (const message of messages) {
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') {
      throw new Error('聊天消息格式无效');
    }
    if (message.attachments !== undefined && !Array.isArray(message.attachments)) throw new Error('附件格式无效');
  }
  const last = messages[messages.length - 1];
  if (last.role !== 'user') throw new Error('最后一条消息必须是当前用户消息');
  let lastAssistant=messages.length-2;
  while(lastAssistant>=0 && !isCompletedAssistant(messages[lastAssistant])) lastAssistant--;
  const incompleteTail=messages.slice(lastAssistant+1,-1);
  if(!attachmentCost && incompleteTail.some(m=>m.attachments?.length) && !last.attachments?.length) throw new Error('上一条未完成的消息含附件，请重新添加附件后继续');
  if(attachmentCost && incompleteTail.some(m=>(m.attachments||[]).some(file=>attachmentCost(file)==null))) throw new Error('上一条未完成消息的附件不可用，请重新添加附件后继续');

  let droppedAttachments = 0;
  const history = messages.slice(0, -1).map(message => {
    const attachments = message.attachments || [];
    const kept = attachmentCost ? attachments.filter(file => attachmentCost(file) != null) : [];
    droppedAttachments += attachments.length - kept.length;
    return { ...message, ...(message.attachments !== undefined ? { attachments: kept } : {}) };
  });
  const current = { ...last, ...(last.attachments !== undefined ? { attachments: [...last.attachments] } : {}) };
  const measure=(m,isCurrent)=>measureMessage?measureMessage(m,isCurrent):JSON.stringify({role:m.role,content:m.content,...(m.attachments?.length?{attachments:m.attachments}:{})}).length+(isCurrent?currentAttachmentChars:(attachmentCost?(m.attachments||[]).reduce((sum,file)=>sum+attachmentCost(file),0):0));
  let used=2+measure(current,true);
  if (used > maxChars) throw new Error('当前消息和附件超过上下文预算，请缩短内容或减少附件');

  const turns = [];
  let turn = [],turnStart=0;
  for (let index=0;index<history.length;index++) { const message=history[index];
    if (message.role === 'user' && turn.length) { turns.push({messages:turn,start:turnStart}); turn = [];turnStart=index; }
    turn.push(message);
  }
  if (turn.length) turns.push({messages:turn,start:turnStart});
  const selectedTurns=[];
  let keepCount = 0;
  let inIncompleteTail = true;
  for (let i = turns.length - 1; i >= 0; i--) {
    const candidate = turns[i].messages;
    if (candidate[0]?.role !== 'user') continue;
    const incomplete=turns[i].start>lastAssistant||!candidate.some(isCompletedAssistant);
    if (incomplete && !inIncompleteTail) continue;
    if (!incomplete) inIncompleteTail=false;
    const cost=candidate.reduce((sum,m)=>sum+measure(m,false)+1,0);
    if (used+cost > maxChars) {
      if(incomplete && candidate.some(m=>m.attachments?.length)) throw new Error('上一条未完成的消息和附件超过上下文预算，请缩短后重试');
      const stripped = candidate.map(m => ({...m, ...(m.attachments ? {attachments:[]} : {})}));
      const strippedCost=stripped.reduce((sum,m)=>sum+measure(m,false)+1,0);
      if(used+strippedCost <= maxChars){ droppedAttachments += candidate.reduce((n,m)=>n+(m.attachments||[]).length,0); selectedTurns.push(stripped);used+=strippedCost;keepCount+=candidate.length;continue; }
      if(incomplete) throw new Error('上一条未完成的消息和当前消息超过上下文预算，请缩短后重试'); break;
    }
    selectedTurns.push(candidate);used+=cost;
    keepCount += candidate.length;
  }
  droppedAttachments += history.slice(0, history.length-keepCount).reduce((n,m)=>n+(m.attachments||[]).length,0);
  return { messages: [...selectedTurns.reverse().flat(),current], droppedMessages: history.length - keepCount, droppedAttachments, usedChars: used };
}
module.exports = { budgetMessages, isCompletedAssistant };
