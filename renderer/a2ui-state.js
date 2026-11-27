'use strict';
// State-only A2UI v1 subset. Owner identities and opaque leases must be held
// by trusted transport code; this module alone is not an authorization boundary.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.a2uiState = factory();
})(typeof globalThis === 'object' ? globalThis : this, () => {
  const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
  function clone(value) {
    const json = JSON.stringify(value);
    if (typeof json !== 'string' || json.length > 200000) throw Error('A2UI 数据无效或过大');
    return JSON.parse(json);
  }
  function validId(value) { return typeof value === 'string' && value.length > 0 && value.length <= 256; }
  function pointer(value) {
    if (typeof value !== 'string' || value.length > 1024 || !value.startsWith('/') || /~(?![01])/.test(value)) throw Error('数据路径无效');
    const keys = value.slice(1).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (keys.some(k => forbidden.has(k))) throw Error('不支持的数据路径');
    return keys;
  }
  function related(a, b) { return a === '/' || b === '/' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/'); }
  function setValue(rootValue, path, value, remove = false, createParents = false) {
    if (path === '/') return clone(value);
    const keys = pointer(path); let target = rootValue;
    for (const key of keys.slice(0, -1)) {
      if (!target || typeof target !== 'object') { if (remove) return rootValue; throw Error('数据路径父级不可用'); }
      if (!Object.hasOwn(target, key)) { if (remove) return rootValue; if (!createParents || Array.isArray(target)) throw Error('数据路径父级不可用'); target[key] = {}; }
      target = target[key];
    }
    const key = keys.at(-1);
    if (!target || typeof target !== 'object') { if (remove) return rootValue; throw Error('数据路径父级不可用'); }
    if (Array.isArray(target)) {
      if (remove || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= target.length) throw Error('不支持此数组更新');
    }
    if (remove) delete target[key]; else target[key] = clone(value);
    return rootValue;
  }
  function createRegistry({allowDynamicCatalog=false}={}) {
    const allowedDynamicCatalog=allowDynamicCatalog===true?'urn:uuid:374ba730-01f4-4c1c-9fb2-b108f0bca021':null;
    const owners = new Map();
    const leases = new WeakMap();
    const submissions = new WeakMap();
    function validOwner(identity) { if (typeof identity !== 'string' || !identity || identity.length > 1024) throw Error('代理标识无效'); }
    function issue(identity, state) {
      const lease=Object.freeze(Object.create(null)), entry={identity,state,active:true};
      leases.set(lease,entry); owners.set(identity,entry); return lease;
    }
    function entryFor(lease) {
      const entry=lease && typeof lease==='object' ? leases.get(lease) : undefined;
      if(!entry || !entry.active || owners.get(entry.identity)!==entry) throw Error('代理租约已关闭或无效');
      return entry;
    }
    function group(lease) { return entryFor(lease).state; }
    function openOwner(identity) {
      validOwner(identity); if(owners.has(identity)) throw Error('代理已打开');
      if(owners.size>=32) throw Error('代理数量超过限制');
      return issue(identity,{surfaces:new Map(),generations:new Map()});
    }
    function closeOwner(lease) { const entry=entryFor(lease);entry.active=false;owners.delete(entry.identity);entry.state=null; }
    // Rotate before history fills: active surfaces/drafts remain, but all prior
    // leases and late messages addressed to them are invalidated.
    function rotateOwner(lease) {
      const entry=entryFor(lease), state=entry.state;
      const surfaces=new Map();
      for(const [id,s] of state.surfaces){
        const dirty=new Map([...s.dirty].map(([path,item])=>[path,{...item,revision:0,conflicted:!!item.conflicted||s.changes.slice(item.revision).some(p=>related(p,path))}]));
        surfaces.set(id,{...s,changes:[],changeChars:0,dirty});
      }
      const next={surfaces,generations:new Map([...surfaces].map(([id,s])=>[id,s.generation]))};
      entry.active=false;entry.state=null;return issue(entry.identity,next);
    }
    function apply(owner, message) {
      const g = group(owner), m = clone(message);
      if (m.version !== '1.0') throw Error('仅支持 A2UI v1.0');
      const kinds = ['createSurface','updateComponents','updateDataModel','deleteSurface'].filter(k => Object.hasOwn(m, k));
      if (kinds.length !== 1) throw Error('A2UI 消息类型无效');
      const type = kinds[0], x = m[type];
      if (!x || typeof x !== 'object' || !validId(x.surfaceId)) throw Error('surface 无效');
      if (type === 'createSurface') {
        const catalog='https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
        if(x.catalogId&&x.catalogId!==catalog&&x.catalogId!==allowedDynamicCatalog&&!['urn:uuid:940ae6a4-9cbe-4ca1-b5c2-8a65545b3d94','urn:uuid:03c99954-41a8-4efd-b09b-6177a57fe526','urn:uuid:22d77118-d4fd-465d-9e8a-16c030d2433e','urn:uuid:c7ff0f7f-113d-4a31-8690-77c801aef63b'].includes(x.catalogId)||x.theme)throw Error('不支持此 A2UI catalog 或主题');
        if (g.surfaces.has(x.surfaceId) || g.surfaces.size >= 16 || (x.sendDataModel !== undefined && typeof x.sendDataModel !== 'boolean')) throw Error('surface 无效或重复');
        if (!g.generations.has(x.surfaceId) && g.generations.size >= 256) throw Error('surface 历史数量超过限制');
        const data = clone(x.dataModel === undefined ? {} : x.dataModel);
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('初始数据模型必须是对象');
        const components = x.components === undefined ? [] : x.components;
        if (!Array.isArray(components) || components.length > 500 || components.some(c => !c || !validId(c.id)||c['@catalogId']&&c['@catalogId']!==catalog&&c['@catalogId']!==allowedDynamicCatalog&&!['urn:uuid:940ae6a4-9cbe-4ca1-b5c2-8a65545b3d94','urn:uuid:03c99954-41a8-4efd-b09b-6177a57fe526','urn:uuid:22d77118-d4fd-465d-9e8a-16c030d2433e','urn:uuid:c7ff0f7f-113d-4a31-8690-77c801aef63b'].includes(c['@catalogId']))) throw Error('组件无效');
        const generation = (g.generations.get(x.surfaceId) || 0) + 1;
        g.generations.set(x.surfaceId, generation);
        g.surfaces.set(x.surfaceId, {generation, catalogId:x.catalogId||'', sync:x.sendDataModel === true, data, components:new Map(components.map(c => [c.id,c])), changes:[], changeChars:0, dirty:new Map()});
        return generation;
      }
      const s = g.surfaces.get(x.surfaceId); if (!s) throw Error('surface 尚未创建');
      if (type === 'deleteSurface') { g.surfaces.delete(x.surfaceId); return s.generation; }
      if (type === 'updateComponents') {
        const catalog='https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
        if (!Array.isArray(x.components) || x.components.length > 500 || x.components.some(c => !c || !validId(c.id)||c['@catalogId']&&c['@catalogId']!==catalog&&c['@catalogId']!==allowedDynamicCatalog&&!['urn:uuid:940ae6a4-9cbe-4ca1-b5c2-8a65545b3d94','urn:uuid:03c99954-41a8-4efd-b09b-6177a57fe526','urn:uuid:22d77118-d4fd-465d-9e8a-16c030d2433e','urn:uuid:c7ff0f7f-113d-4a31-8690-77c801aef63b'].includes(c['@catalogId']))) throw Error('组件无效');
        const next = new Map(s.components); for (const c of x.components) next.set(c.id,c);
        if (next.size > 1000) throw Error('组件数量超过限制'); clone([...next.values()]); s.components = next; return s.generation;
      }
      if (!Object.hasOwn(x,'value')) throw Error('数据更新缺少 value');
      const path = x.path === undefined ? '/' : x.path; pointer(path);
      if (s.changes.length >= 10000) throw Error('数据更新次数超过限制');
      if (s.changeChars + path.length > 262144) throw Error('数据更新历史超过限制');
      const next = setValue(clone(s.data),path,x.value,x.value === null && path !== '/',true);
      clone(next); // Validate the complete post-update model before committing.
      s.data = next; s.changes.push(path); s.changeChars += path.length;
      return s.generation;
    }
    function applyBatch(owner, messages) {
      entryFor(owner);
      if (!Array.isArray(messages) || messages.length > 500) throw Error('消息数组无效');
      return messages.map(message => { try { return {ok:true,generation:apply(owner,message)}; } catch (error) { return {ok:false,error:String(error.message)}; } });
    }
    function draft(owner, id, generation, path, value) {
      const s = group(owner).surfaces.get(id); if (!s || s.generation !== generation) throw Error('surface 已更改');
      if (path === '/' || !path.startsWith('/')) throw Error('草稿路径无效'); pointer(path);
      if (s.dirty.size >= 1000 && !s.dirty.has(path)) throw Error('草稿数量超过限制');
      const newValue=clone(value), next=new Map(s.dirty); next.set(path,{value:newValue,revision:s.changes.length});
      if (JSON.stringify([...next]).length > 524288) throw Error('草稿总量超过限制');
      s.dirty=next;
    }
    function confirm(owner,id,generation) {
      const s=group(owner).surfaces.get(id); if(!s || s.generation!==generation) throw Error('surface 已更改');
      for (const item of s.dirty.values()) { item.revision=s.changes.length;item.conflicted=false; }
    }
    function discardDraft(owner,id,generation,path) {
      const s=group(owner).surfaces.get(id);if(!s||s.generation!==generation)throw Error('surface 已更改');
      pointer(path);return s.dirty.delete(path);
    }
    // Tickets bind the exact edit objects and server revision at submission.
    // Re-entering even the same value replaces the edit and must not be lost.
    function captureSubmission(owner,id,generation,entries) {
      const s=group(owner).surfaces.get(id);if(!s||s.generation!==generation)throw Error('surface 已更改');
      if(!Array.isArray(entries)||entries.length>1000)throw Error('提交草稿无效');
      const items=new Map();
      for(const pair of entries){
        if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||items.has(pair[0]))throw Error('提交草稿无效');
        pointer(pair[0]);const current=s.dirty.get(pair[0]);
        if(!current||JSON.stringify(current.value)!==JSON.stringify(pair[1]))throw Error('草稿已更改，请重新提交');
        for(const path of items.keys())if(related(path,pair[0]))throw Error('提交草稿路径重叠，无法确认');
        items.set(pair[0],{current,revision:current.revision,conflicted:current.conflicted,serverVersion:s.changes.length});
      }
      const ticket=Object.freeze(Object.create(null));submissions.set(ticket,{owner,id,generation,items});return ticket;
    }
    function commitSubmission(owner,ticket) {
      const groupState=group(owner),submission=submissions.get(ticket);
      if(!submission||submission.owner!==owner)throw Error('提交凭据无效');
      const submittedPaths=[...submission.items.keys()];
      for(let i=0;i<submittedPaths.length;i++)for(let j=i+1;j<submittedPaths.length;j++)if(related(submittedPaths[i],submittedPaths[j]))throw Error('提交草稿路径重叠，无法确认');
      const s=groupState.surfaces.get(submission.id);if(!s||s.generation!==submission.generation){submissions.delete(ticket);return [];}
      const removed=[];
      for(const [key,saved] of submission.items){const current=s.dirty.get(key);
        if(current===saved.current&&current.revision===saved.revision&&current.conflicted===saved.conflicted&&!s.changes.slice(saved.serverVersion).some(p=>related(p,key)))removed.push(key);}
      // Promote only confirmed, unchanged edits into the local baseline. Build
      // the entire next model first so a failing merge cannot partially clear
      // drafts or roll back unrelated updates received during the request.
      if(removed.length){let next=clone(s.data);for(const key of removed)next=setValue(next,key,s.dirty.get(key).value);clone(next);s.data=next;for(const key of removed)s.dirty.delete(key);}
      submissions.delete(ticket);
      return removed;
    }
    function snapshot(owner) {
      const surfaces = Object.create(null);
      for (const [id,s] of group(owner).surfaces) {
        if (!s.sync) continue;
        let data = clone(s.data); const paths=[...s.dirty.keys()];
        for (let i=0;i<paths.length;i++) {
          const key=paths[i], entry=s.dirty.get(key);
          if(entry.conflicted||s.changes.slice(entry.revision).some(p=>related(p,key))) throw Error('服务端更新与本地草稿冲突，请确认');
          if(paths.slice(i+1).some(p=>related(p,key))) throw Error('草稿路径重叠，无法同步');
          data=setValue(data,key,entry.value);
        }
        surfaces[id]=clone(data);
      }
      return {version:'1.0',surfaces};
    }
    // Export only surfaces which opted into model synchronization. Calling
    // snapshot first applies the same conflict and overlap checks as sending.
    function exportDrafts(owner) {
      snapshot(owner);
      const drafts=[];
      for (const [surfaceId,s] of group(owner).surfaces) {
        if (!s.sync || !s.dirty.size) continue;
        drafts.push({surfaceId,generation:s.generation,entries:[...s.dirty].map(([path,item])=>[path,clone(item.value)])});
      }
      return clone(drafts);
    }
    function captureSync(owner) {
      const model=snapshot(owner);
      const drafts=exportDrafts(owner);
      return {model,drafts};
    }
    function restoreDrafts(owner,drafts) {
      const g=group(owner);
      if(!Array.isArray(drafts)||drafts.length>16)throw Error('表单草稿无效');
      const saved=new Map([...g.surfaces].map(([id,s])=>[id,s.dirty]));
      const seen=new Set();
      try{
        for(const item of drafts){
          if(!item||typeof item.surfaceId!=='string'||seen.has(item.surfaceId)||!Array.isArray(item.entries))throw Error('表单草稿无效');
          seen.add(item.surfaceId);const surface=g.surfaces.get(item.surfaceId);
          if(!surface||surface.generation!==item.generation)throw Error('表单已更改，请检查草稿');
          const paths=new Set();
          for(const pair of item.entries){if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||paths.has(pair[0]))throw Error('表单草稿无效');paths.add(pair[0]);if([...surface.dirty.keys()].some(key=>related(key,pair[0])))throw Error('请先处理当前表单编辑，再恢复草稿');draft(owner,item.surfaceId,item.generation,pair[0],pair[1]);surface.dirty.get(pair[0]).conflicted=true;}
        }
      }catch(error){for(const [id,dirty] of saved)g.surfaces.get(id).dirty=dirty;throw error;}
    }
    // A detached copy for rendering; mutating it cannot change registry state.
    function inspect(owner) {
      const result=new Map();
      for(const [id,s] of group(owner).surfaces) result.set(id,{
        generation:s.generation,catalogId:s.catalogId,data:clone(s.data),components:new Map([...s.components].map(([key,value])=>[key,clone(value)])),
        changes:[...s.changes],changeDetails:s.changes.map((path,index)=>[path,String(index)])
      });
      return result;
    }
    return {openOwner,closeOwner,rotateOwner,apply,applyBatch,draft,confirm,discardDraft,captureSubmission,commitSubmission,snapshot,exportDrafts,captureSync,restoreDrafts,inspect};
  }
  return {createRegistry};
});
