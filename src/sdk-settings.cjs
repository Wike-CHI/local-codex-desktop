'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Empty reasoning effort leaves the choice to the configured provider.
const SDK_DEFAULTS = Object.freeze({modelReasoningEffort: '', webSearchMode: 'disabled', outputSchema: null, cyberAccessProgram: '', threadSource: '', skipGitRepoCheck: true, workspaceNetworkAccess: false, additionalDirectories: Object.freeze([])});
const REASONING_EFFORTS = new Set(['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const SEARCH_MODES = new Set(['disabled', 'cached', 'live']);
const CYBER_PROGRAMS = new Set(['', 'standard', 'daybreak_blue', 'daybreak_red']);

function canonicalDirectory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) throw new Error('附加目录路径无效');
  try { const resolved=fs.realpathSync(value);if(!fs.statSync(resolved).isDirectory())throw new Error('not a directory');return resolved; }
  catch { throw new Error('附加目录不存在或无法访问'); }
}
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
function validateSavedAdditionalDirectories(directories) {
  if(!Array.isArray(directories)||directories.length>16)throw new Error('附加目录设置无效，请重新选择');
  return directories.map(value=>{
    let current;
    try {current=canonicalDirectory(value);} catch {throw new Error('附加目录不存在或已变化，请重新选择');}
    if(pathKey(current)!==pathKey(path.resolve(value)))throw new Error('附加目录已发生重定向，请重新选择');
    return current;
  });
}
function mergeSdkSettings(target, input, {selectedAdditionalDirectories=[]}={}) {
  if (Object.hasOwn(input,'workspaceNetworkAccess')) {
    if(typeof input.workspaceNetworkAccess!=='boolean')throw new Error('工作区联网选项无效');
    target.workspaceNetworkAccess=input.workspaceNetworkAccess;
  }
  if (Object.hasOwn(input,'skipGitRepoCheck')) {
    if(typeof input.skipGitRepoCheck!=='boolean')throw new Error('Git 仓库检查选项无效');
    target.skipGitRepoCheck=input.skipGitRepoCheck;
  }
  if (Object.hasOwn(input,'threadSource')) {
    if(typeof input.threadSource!=='string'||input.threadSource.length>128||/[\x00-\x1f\x7f]/.test(input.threadSource))throw new Error('会话来源无效');
    target.threadSource=input.threadSource.trim();
  }
  if (Object.hasOwn(input,'additionalDirectories')) {
    if(!Array.isArray(input.additionalDirectories)||input.additionalDirectories.length>16)throw new Error('附加目录最多 16 个');
    const permitted=new Set();
    // Existing paths and picker grants are already canonicalized when granted.
    // Do not resolve them again here: a symlink could have changed its target
    // since the user made the selection.
    for(const value of [...(Array.isArray(target.additionalDirectories)?target.additionalDirectories:[]),...selectedAdditionalDirectories]){
      if(typeof value==='string' && path.isAbsolute(value))permitted.add(pathKey(path.resolve(value)));
    }
    const seen=new Set(), directories=[];
    for(const value of input.additionalDirectories){const resolved=canonicalDirectory(value),key=pathKey(resolved);if(!permitted.has(key))throw new Error('请通过目录选择器选择附加目录');if(!seen.has(key)){seen.add(key);directories.push(resolved);}}
    target.additionalDirectories=directories;
  }
  if (Object.hasOwn(input, 'modelReasoningEffort')) {
    if (!REASONING_EFFORTS.has(input.modelReasoningEffort)) throw new Error('无效的模型推理强度');
    target.modelReasoningEffort = input.modelReasoningEffort;
  }
  if (Object.hasOwn(input, 'webSearchMode')) {
    if (!SEARCH_MODES.has(input.webSearchMode)) throw new Error('无效的网页搜索模式');
    target.webSearchMode = input.webSearchMode;
  }
  if (Object.hasOwn(input, 'cyberAccessProgram')) {
    if (!CYBER_PROGRAMS.has(input.cyberAccessProgram)) throw new Error('无效的 Cyber 访问选项');
    target.cyberAccessProgram = input.cyberAccessProgram;
  }
  if (Object.hasOwn(input, 'outputSchema')) {
    let schema = input.outputSchema;
    if (schema === '' || schema === null) schema = null;
    else {
      try {
        if (typeof schema === 'string') {
          if (schema.length > 65536) throw new Error('too large');
          schema = JSON.parse(schema);
        }
        if (!schema || typeof schema !== 'object' || Array.isArray(schema) || JSON.stringify(schema).length > 65536) throw new Error('not an object');
      } catch { throw new Error('JSON Schema 必须是有效的 JSON 对象，且不超过 65536 字符'); }
    }
    target.outputSchema = schema;
  }
  return target;
}

function turnOptions(settings, signal) {
  return {signal, ...(settings.outputSchema ? {outputSchema:settings.outputSchema} : {}),
    ...(settings.cyberAccessProgram ? {cyberAccessProgram:settings.cyberAccessProgram} : {})};
}

module.exports = {SDK_DEFAULTS, mergeSdkSettings, turnOptions, validateSavedAdditionalDirectories};
