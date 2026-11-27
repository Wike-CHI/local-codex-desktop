'use strict';

// SDK item updates contain complete snapshots, not guaranteed token deltas.
// Keep the first-seen item order so replacements and multiple messages reconcile.
function createCodexMessageStream(emit) {
  const items = new Map();
  let visible = '';
  return {
    accept(event) {
      const item = event?.item;
      if (!['item.started', 'item.updated', 'item.completed'].includes(event?.type) ||
          item?.type !== 'agent_message' || typeof item.id !== 'string' || typeof item.text !== 'string') return false;
      const previous = items.get(item.id);
      if (previous?.completed && event.type !== 'item.completed') return true;
      items.set(item.id, {text:item.text, completed:previous?.completed || event.type === 'item.completed'});
      const next = [...items.values()].map(entry=>entry.text).join('');
      if (next !== visible) {
        if (next.startsWith(visible)) emit({type: 'delta', text: next.slice(visible.length)});
        else emit({type: 'replace', text: next});
        visible = next;
      }
      return true;
    },
    text() { return visible; },
    completedText() { return [...items.values()].filter(entry=>entry.completed).map(entry=>entry.text).join(''); },
  };
}
module.exports = {createCodexMessageStream};
