'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {_electron: electron} = require('playwright-core');

test('Electron workspace search is session-scoped and can be cancelled', {timeout:60000}, async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.workspace-search-ui-'));
  const data = path.join(root, 'data'), workspace = path.join(root, 'workspace'), outside = path.join(root, 'outside');
  for (const dir of [data, workspace, outside]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(workspace, 'code.js'), 'before\nneedle in workspace\n');
  fs.writeFileSync(path.join(outside, 'secret.js'), 'needle outside');
  for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(workspace, `fixture-${i}.txt`), 'placeholder');
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({workspace,workspaceExplicit:true,baseUrl:'http://127.0.0.1:19999/v1',model:'mock',mode:'local',sandbox:'read-only'}));
  let app;
  try {
    app = await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(), args:['.',`--user-data-dir=${data}`]});
    const page = await app.firstWindow();
    await page.waitForFunction(() => typeof window.localAI?.searchWorkspace === 'function');
    const session = await page.evaluate(() => window.localAI.createSession());
    const found = await page.evaluate(({id}) => window.localAI.searchWorkspace('needle', id, crypto.randomUUID()), {id:session.id});
    assert.deepEqual(found.matches.map(x => [x.path, x.line]), [['code.js',2]]);
    assert.equal(found.matches[0].absolutePath.toLowerCase(), path.join(fs.realpathSync(workspace),'code.js').toLowerCase());
    await assert.rejects(page.evaluate(() => window.localAI.searchWorkspace('needle','not-a-session',crypto.randomUUID())), /搜索请求无效/);
    const cancellation = await page.evaluate(async ({id}) => {
      const requestId = crypto.randomUUID();
      const result = window.localAI.searchWorkspace('placeholder', id, requestId).then(() => 'completed', () => 'cancelled');
      const accepted = await window.localAI.cancelWorkspaceSearch(requestId);
      return {accepted, result:await result};
    }, {id:session.id});
    assert.equal(cancellation.accepted, true);
    assert.equal(cancellation.result, 'cancelled');
  } finally { if (app) await app.close(); try { fs.rmSync(root,{recursive:true,force:true}); } catch {} }
});
