'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {threadOptions} = require('../src/thread-options.cjs');
const {Store} = require('../src/store.cjs');

test('full access enables unsandboxed mode and network without changing other modes', () => {
  for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
    const result = threadOptions({model:'test', workspace:process.cwd(), sandbox:mode});
    assert.equal(result.sandboxMode, mode);
    assert.equal(result.networkAccessEnabled, mode === 'danger-full-access');
    assert.equal(result.approvalPolicy, 'never');
  }
});

test('full access setting can be saved and reopened', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-setting-'));
  let store;
  try {
    store = new Store(dir);
    store.saveSettings({workspace:dir, sandbox:'danger-full-access'});
    store.close();
    store = new Store(dir);
    assert.equal(store.settings().sandbox, 'danger-full-access');
  } finally {
    store?.close();
    fs.rmSync(dir, {recursive:true, force:true});
  }
});

test('workspace write network access is independently opt-in and persists', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desktop-network-setting-'));let store;
  try {
    store=new Store(dir);assert.equal(store.settings().workspaceNetworkAccess,false);
    assert.equal(threadOptions({...store.settings(),sandbox:'workspace-write'}).networkAccessEnabled,false);
    store.saveSettings({workspaceNetworkAccess:true});store.close();store=new Store(dir);
    assert.equal(store.settings().workspaceNetworkAccess,true);
    assert.equal(threadOptions({...store.settings(),sandbox:'workspace-write'}).networkAccessEnabled,true);
    assert.equal(threadOptions({...store.settings(),sandbox:'read-only'}).networkAccessEnabled,false);
    assert.equal(threadOptions({...store.settings(),sandbox:'danger-full-access'}).networkAccessEnabled,true);
    assert.throws(()=>store.saveSettings({workspaceNetworkAccess:'true'}),/联网/);
  } finally {store?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
