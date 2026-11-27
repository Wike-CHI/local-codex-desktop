'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compatibleCodexPath } = require('../src/codex-runtime.cjs');

test('always delegates CLI selection to the SDK even when a path is supplied', () => {
  assert.equal(compatibleCodexPath(), null);
  assert.equal(compatibleCodexPath({ platform:'win32', arch:'x64', env:{ LOCAL_CODEX_COMPAT_CLI:'C:\\fixture\\codex.exe' }, read:()=>{throw Error('must not read');} }), null);
});
