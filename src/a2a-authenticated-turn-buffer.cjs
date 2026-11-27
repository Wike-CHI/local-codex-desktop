'use strict';

// This buffers trusted-runner events only. It is not an owner authorization
// boundary and cannot detect arbitrary encodings or unrelated-field reordering.
const FAILURE = 'A2A 认证结果无法安全处理';
const PHASES = new Set(['completed', 'input-required', 'auth-required']);

function createAuthenticatedTurnBuffer({owner, revision, secrets, verifyBinding, maxBytes = 2 * 1024 * 1024, maxMessages = 1000} = {}) {
  if (typeof owner !== 'string' || !owner || typeof revision !== 'string' || !revision ||
      !Array.isArray(secrets) || secrets.length > 32 || secrets.some(s => typeof s !== 'string' || !s || s.length > 4096) ||
      typeof verifyBinding !== 'function' || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 8 * 1024 * 1024 ||
      !Number.isSafeInteger(maxMessages) || maxMessages < 1 || maxMessages > 4096) throw Error(FAILURE);
  let keys = [...new Set(secrets)], items = [], bytes = 0, active = true;
  let valueTail = '', allTail = '', semanticTail = '';
  const keep = Math.max(0, ...keys.map(k => k.length - 1));
  function discard() { active = false; items = []; keys = []; valueTail = allTail = semanticTail = ''; bytes = 0; }
  function fail() { discard(); throw Error(FAILURE); }
  function check(text, tail) {
    const combined = tail + text;
    for (const key of keys) if (combined.includes(key)) fail();
    return keep ? combined.slice(-keep) : '';
  }
  function scan(value) {
    if (typeof value === 'string') { valueTail = check(value, valueTail); allTail = check(value, allTail); return; }
    if (Array.isArray(value)) { for (const item of value) scan(item); return; }
    if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
      allTail = check(key, allTail); scan(item);
    }
  }
  function scanIndividual(value) {
    if (typeof value === 'string') { for (const key of keys) if (value.includes(key)) fail(); return; }
    if (Array.isArray(value)) { for (const item of value) scanIndividual(item); return; }
    if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { scanIndividual(key); scanIndividual(item); }
  }
  // Protocol routing labels are not displayed content and otherwise interrupt
  // text assembled from consecutive messages. Data-model keys are user data,
  // so treat all their values as content regardless of their property names.
  const structural = new Set(['version', 'surfaceId', 'id', 'component', 'catalogId', '@catalogId', 'path', '@path', 'sourceComponentId']);
  function scanSemantic(value, dataModel = false) {
    if (typeof value === 'string') { semanticTail = check(value, semanticTail); return; }
    if (Array.isArray(value)) { for (const item of value) scanSemantic(item, dataModel); return; }
    if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
      if (!dataModel && structural.has(key)) continue;
      scanSemantic(item, dataModel || key === 'dataModel' || key === 'value');
    }
  }
  function bindingValid() { try { return verifyBinding(owner, revision) === true; } catch { return false; } }
  function accept(event) {
    if (!active || !bindingValid()) fail();
    let copy, serialized;
    try {
      serialized = JSON.stringify(event);
      if (typeof serialized !== 'string') fail();
      const n = Buffer.byteLength(serialized, 'utf8');
      if (items.length >= maxMessages || n > maxBytes - bytes) fail();
      copy = JSON.parse(serialized);
      if (!copy || typeof copy !== 'object' || Array.isArray(copy) ||
          !['text', 'a2ui'].includes(copy.type)) fail();
      if (copy.type === 'text' && typeof copy.text !== 'string') fail();
      if (copy.type === 'a2ui' && (copy.owner !== owner || !Array.isArray(copy.messages) || copy.messages.length > 500 ||
          copy.messages.some(m => !m || typeof m !== 'object' || Array.isArray(m)))) fail();
      // Routing metadata is checked independently, so event envelope fields do
      // not break the consecutive stream of content values across events.
      scanIndividual(copy);
      if (copy.type === 'text') semanticTail = check(copy.text, semanticTail);
      else { scan(copy.messages); scanSemantic(copy.messages); }
      items.push(copy); bytes += n;
    } catch { fail(); }
  }
  function freeze(value) {
    if (value && typeof value === 'object') { for (const v of Object.values(value)) freeze(v); Object.freeze(value); }
    return value;
  }
  function seal({phase, revision: confirmedRevision} = {}) {
    if (!active || !PHASES.has(phase) || confirmedRevision !== revision || !bindingValid()) fail();
    const result = freeze(items); items = []; keys = []; valueTail = allTail = semanticTail = ''; bytes = 0; active = false;
    return result;
  }
  return Object.freeze({accept, seal, discard});
}
module.exports = {createAuthenticatedTurnBuffer};
