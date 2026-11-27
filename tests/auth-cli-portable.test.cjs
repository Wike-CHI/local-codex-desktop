'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('authenticated HTTP MCP and CLI fail closed even with a supplied runtime', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main.cjs'), 'utf8');
  const start = main.indexOf('function assertAuthenticatedCompatibility(');
  const end = main.indexOf('\nasync function runCodex(', start);
  assert.ok(start >= 0 && end > start, 'production compatibility gate exists');
  const check = vm.runInNewContext(`(${main.slice(start, end)})`, {
    require: name => {
      assert.equal(name, './rea-classifier.cjs');
      return { classifyEnabledCommands() {} };
    }
  });
  const config = { browserEnabled:false, cliEnabled:true, teamEnabled:false, mcpServers:[{ enabled:true, instanceId:'fixture' }] };
  assert.throws(() => check({ config, credentials:{fixture:'synthetic'} }, [], { sandbox:'danger-full-access' }, 'C:\\fixture\\codex.exe'), /暂不支持同时启用认证 HTTP MCP 与代理 CLI/);
  assert.doesNotThrow(() => check({ config, credentials:{} }, [], { sandbox:'danger-full-access' }, null));
});
