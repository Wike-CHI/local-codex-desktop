'use strict';
const { isDeepStrictEqual } = require('node:util');

// Build candidate UI instances only from a committed surface.  This module is
// deliberately not a dispatch gate: callers must also validate drafts and
// actions against the same committed snapshot before enabling dynamic forms.
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
function resolvePath(ref, scope = '') {
  if (typeof ref !== 'string' || typeof scope !== 'string' || /~(?![01])/.test(ref) || /~(?![01])/.test(scope)) throw Error('A2UI 列表路径无效');
  const path = ref === '' ? (scope || '/') : ref.startsWith('/') ? ref : `${scope}/${ref}`;
  if (path.length > 2048 || !path.startsWith('/')) throw Error('A2UI 列表路径无效');
  if (path !== '/') for (const segment of path.slice(1).split('/')) {
    const decoded = segment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!segment || FORBIDDEN.has(decoded)) throw Error('A2UI 列表路径无效');
  }
  return path;
}
function readPath(model, path) {
  if (path === '/') return model;
  let value = model;
  for (const encoded of path.slice(1).split('/')) {
    const key = encoded.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}
function collectInstances(surface, budget = { count: 0 }) {
  if (!surface || !(surface.components instanceof Map) || !budget || !Number.isSafeInteger(budget.count) || budget.count < 0) throw Error('A2UI 表单无效');
  const instances = [], listPaths = new Set(), stack = [{ id: 'root', scope: '', parents: new Set() }];
  while (stack.length) {
    const { id, scope, parents } = stack.pop();
    if (++budget.count > 1000) throw Error('A2UI 渲染数量超过限制');
    if (parents.has(id) || parents.size > 64) throw Error('A2UI 组件循环或层级过深');
    const component = surface.components.get(id);
    if (!component) throw Error('A2UI 子组件不存在');
    instances.push({ id, scope, component });
    const next = new Set(parents); next.add(id);
    let children = [];
    if (['Column', 'Row', 'List'].includes(component.component)) {
      const spec = component.children;
      if (Array.isArray(spec)) {
        if (spec.length > 100) throw Error('A2UI 子组件数量超过限制');
        children = spec.map(child => ({ id: child, scope }));
      } else if (spec && typeof spec === 'object' && !Array.isArray(spec) && Object.keys(spec).length === 2 && typeof spec.path === 'string' && typeof spec.componentId === 'string') {
        const path = resolvePath(spec.path, scope);
        const items = readPath(surface.data, path);
        if (!Array.isArray(items)) throw Error('A2UI 列表数据无效');
        if (items.length > 1000 - budget.count) throw Error('A2UI 渲染数量超过限制');
        listPaths.add(path);
        children = items.map((_, index) => ({ id: spec.componentId, scope: `${path === '/' ? '' : path}/${index}` }));
      } else throw Error('A2UI 子组件无效');
    } else if (component.component === 'Card' || component.component === 'Button') {
      if (component.child) children = [{ id: component.child, scope }];
    } else if (component.component === 'ChoicePicker') {
      if (!Array.isArray(component.options) || component.options.length > 100) throw Error('A2UI 选项无效');
      budget.count += component.options.length + (component.filterable === true ? 2 : 0);
      if (budget.count > 1000) throw Error('A2UI 渲染数量超过限制');
    }
    for (const child of children) {
      if (typeof child.id !== 'string') throw Error('A2UI 子组件无效');
      stack.push({ ...child, parents: next });
    }
  }
  return { instances, listPaths };
}
// A local edit cannot change the array that was used to authenticate an
// instance, or any ancestor containing it. Row fields may be validated by the
// caller against their exact instantiated controls separately.
function assertStableDraftPaths(paths, listPaths) {
  if (!Array.isArray(paths) || !(listPaths instanceof Set)) throw Error('A2UI 草稿无效');
  for (const path of paths) {
    if (resolvePath(path) !== path || path === '/') throw Error('A2UI 草稿路径无效');
    for (const listPath of listPaths) {
      if (path === listPath || listPath.startsWith(path + '/')) throw Error('不能通过草稿更改列表结构');
      const prefix = listPath === '/' ? '/' : listPath + '/';
      if (path.startsWith(prefix) && (/^(?:0|[1-9]\d*)$/.test(path.slice(prefix.length)) || path.slice(prefix.length) === 'length')) throw Error('不能通过草稿更改列表结构');
    }
  }
}
// The renderer supplies scope only as an assertion. Neither scope nor any
// resolved context is sent onward before matching the committed instance tree.
function validateInstanceAction(surface, model, action, submitted) {
  if (!action || typeof action !== 'object' || typeof action.sourceComponentId !== 'string' || typeof action.instanceScope !== 'string' || !action.context || typeof action.context !== 'object' || Array.isArray(action.context)) throw Error('A2UI 动作无效');
  const tree = collectInstances(surface);
  const matches = tree.instances.filter(item => item.id === action.sourceComponentId && item.scope === action.instanceScope);
  if (matches.length !== 1 || matches[0].component.component !== 'Button') throw Error('A2UI 动作来源无效');
  const event = matches[0].component.action?.event;
  if (!event || event.name !== action.name) throw Error('A2UI 动作来源无效');
  const paths = new Set(), expected = {};
  function value(ref, acceptedPaths) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return ref;
    if (Object.keys(ref).length !== 1 || typeof ref['@path'] !== 'string') throw Error('A2UI 动作绑定无效');
    const path = resolvePath(ref['@path'], action.instanceScope); acceptedPaths.add(path); return readPath(model, path);
  }
  for (const [key, ref] of Object.entries(event.context || {})) {
    if (FORBIDDEN.has(key)) continue;
    const candidate = new Set(), v = value(ref, candidate);
    if (typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v) || v === null || Array.isArray(v) && v.length <= 100 && v.every(item => typeof item === 'string')) {expected[key] = v; for (const path of candidate) paths.add(path);}
  }
  if (!isDeepStrictEqual(expected, action.context)) throw Error('A2UI 动作内容已变化');
  const messagePaths = new Set(), message = event.userMessage === undefined ? '' : value(event.userMessage, messagePaths);
  if (typeof message === 'string') for (const path of messagePaths) paths.add(path);
  if ((action.userMessage || '') !== (typeof message === 'string' ? message : '')) throw Error('A2UI 动作内容已变化');
  if (!submitted || !Array.isArray(submitted.entries) || submitted.entries.some(pair => !Array.isArray(pair) || pair.length !== 2 || !paths.has(pair[0]))) throw Error('A2UI 提交路径无效');
  assertStableDraftPaths(submitted.entries.map(pair => pair[0]), tree.listPaths);
  return { paths, tree };
}
// Candidate policy only. It is not connected to production dispatch until
// catalog negotiation and renderer conflict recovery have both been reviewed.
function validateInstanceDrafts(surface, entries) {
  const { validateControlValue } = require('./a2ui-outbound-policy.cjs');
  if (!Array.isArray(entries) || entries.length > 1000) throw Error('A2UI 草稿无效');
  const tree = collectInstances(surface), bindings = new Map(), seen = new Set();
  for (const { component: c, scope } of tree.instances) {
    if (Object.hasOwn(c, 'checks') && (!Array.isArray(c.checks) || c.checks.length) || Object.hasOwn(c, '@checks') && (!Array.isArray(c['@checks']) || c['@checks'].length)) throw Error('动态列表暂不支持校验规则');
    if (!['TextField','CheckBox','Slider','DateTimeInput','ChoicePicker'].includes(c.component)) continue;
    if (['enabled','disabled','visible','readOnly','readonly'].some(k => Object.hasOwn(c,k))) throw Error('暂不支持此输入控件状态');
    if (c.component === 'DateTimeInput' && !c.enableDate && !c.enableTime) continue;
    const ref = c.value;
    if (!ref || typeof ref !== 'object' || Array.isArray(ref) || Object.keys(ref).length !== 1 || typeof ref['@path'] !== 'string') continue;
    const path = resolvePath(ref['@path'], scope);
    if (!bindings.has(path)) bindings.set(path, []);
    bindings.get(path).push(c);
  }
  const paths = [];
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || seen.has(entry[0])) throw Error('A2UI 草稿无效');
    const [path, value] = entry; seen.add(path); paths.push(path);
    const controls = bindings.get(path); if (!controls?.length) throw Error('草稿路径不是可编辑字段');
    for (const control of controls) validateControlValue(control, value, readPath(surface.data, path));
  }
  assertStableDraftPaths(paths, tree.listPaths);
  return tree;
}
function validateDynamicCandidate(surface, model, action, submitted, entries) {
  validateInstanceDrafts(surface, entries);
  const rebuilt = structuredClone(surface.data);
  for (const [path, value] of entries) {
    const segments = path.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    let parent = rebuilt;
    for (const key of segments.slice(0,-1)) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent,key)) throw Error('A2UI 草稿路径无效');
      parent = parent[key];
    }
    if (!parent || typeof parent !== 'object') throw Error('A2UI 草稿路径无效');
    parent[segments.at(-1)] = structuredClone(value);
  }
  if (!isDeepStrictEqual(rebuilt, model)) throw Error('A2UI 数据模型已变化，请重新确认');
  const result = validateInstanceAction(surface, model, action, submitted);
  const expected = new Map(entries);
  const required = new Set(entries.map(([path]) => path).filter(path => result.paths.has(path)));
  const seen = new Set();
  for (const [path, value] of submitted.entries) {
    if (seen.has(path) || !expected.has(path) || !isDeepStrictEqual(expected.get(path), value)) throw Error('A2UI 提交快照无效');
    seen.add(path);
  }
  if (seen.size !== required.size || [...required].some(path => !seen.has(path))) throw Error('A2UI 提交快照无效');
  return result;
}
module.exports = { resolvePath, collectInstances, assertStableDraftPaths, validateInstanceAction, validateInstanceDrafts, validateDynamicCandidate };
