'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Store} = require('../src/store.cjs');
const {threadOptions} = require('../src/thread-options.cjs');
const {turnOptions} = require('../src/sdk-settings.cjs');

test('SDK reasoning effort and web search settings persist and reach thread options', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-sdk-options-'));
  let store;
  try {
    store = new Store(dir);
    assert.equal(store.settings().webSearchMode, 'disabled');
    store.saveSettings({workspace: dir, modelReasoningEffort: 'high', webSearchMode: 'cached'});
    store.close();
    store = new Store(dir);
    const settings = store.settings();
    assert.equal(settings.modelReasoningEffort, 'high');
    assert.equal(settings.webSearchMode, 'cached');
    assert.equal(threadOptions(settings).modelReasoningEffort, 'high');
    assert.equal(threadOptions(settings).webSearchMode, 'cached');
    store.saveSettings({modelReasoningEffort: '', webSearchMode: 'disabled'});
    assert.equal(threadOptions(store.settings()).modelReasoningEffort, undefined);
  } finally { store?.close(); fs.rmSync(dir, {recursive:true, force:true}); }
});

test('structured output and optional cyber setting reach individual SDK turns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-sdk-schema-'));
  let store;
  try {
    store = new Store(dir);
    const schema = {type:'object', properties:{answer:{type:'string'}}, required:['answer']};
    store.saveSettings({outputSchema: JSON.stringify(schema), cyberAccessProgram:'standard'});
    const signal = new AbortController().signal;
    assert.deepEqual(turnOptions(store.settings(), signal), {signal, outputSchema:schema, cyberAccessProgram:'standard'});
    store.saveSettings({outputSchema:'', cyberAccessProgram:''});
    assert.deepEqual(turnOptions(store.settings(), signal), {signal});
    assert.throws(() => store.saveSettings({outputSchema:'['}), /JSON Schema/);
    assert.throws(() => store.saveSettings({outputSchema:'[]'}), /JSON Schema/);
    assert.throws(() => store.saveSettings({cyberAccessProgram:'other'}), /Cyber/);
  } finally { store?.close(); fs.rmSync(dir, {recursive:true, force:true}); }
});

test('unsupported SDK options are rejected without changing the persisted settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-sdk-options-'));
  let store;
  try {
    store = new Store(dir);
    assert.throws(() => store.saveSettings({modelReasoningEffort: 'unknown'}), /推理强度/);
    assert.throws(() => store.saveSettings({webSearchMode: 'unexpected'}), /搜索模式/);
    assert.equal(store.settings().webSearchMode, 'disabled');
    assert.equal(store.settings().modelReasoningEffort, '');
  } finally { store?.close(); fs.rmSync(dir, {recursive:true, force:true}); }
});

test('session summaries do not include detailed SDK events', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-sdk-events-'));
  let store;
  try {
    store = new Store(dir);
    const session = store.create();
    store.update(session.id, current => { current.sdkEvents = [{id:'x', text:'detailed event'}]; });
    assert.equal(store.list()[0].sdkEvents, undefined);
    assert.equal(store.get(session.id).sdkEvents[0].text, 'detailed event');
  } finally { store?.close(); fs.rmSync(dir, {recursive:true, force:true}); }
});
