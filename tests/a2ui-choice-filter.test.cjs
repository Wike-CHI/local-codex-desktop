'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

test('staged A2UI choice filter preserves selections and supports scoped dynamic labels', { timeout: 30000 }, async () => {
  const app = await electron.launch({ executablePath: require('../src/runtime-paths.cjs').electronPath(), args: [path.resolve('tests/renderer-fixture.cjs')] });
  try {
    const page = await app.firstWindow();
    for (const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', 'node_modules/dompurify/dist/purify.min.js', 'renderer/message-renderer.js']) await page.addScriptTag({ path: path.resolve(file) });
    const data = { version: '1.0', createSurface: { surfaceId: 'filter', dataModel: { multi: ['a'], single: ['a'], items: [
      { title: '第一组', option: '苹果', chosen: [] }, { title: '第二组', option: '梨子', chosen: [] }
    ] }, components: [
      { id: 'root', component: 'Column', children: ['multi', 'single', 'default', 'false', 'list', 'submit'] },
      { id: 'multi', component: 'ChoicePicker', label: '多选', variant: 'multipleSelection', filterable: true, value: { '@path': '/multi' }, options: [{ label: 'Alpha', value: 'a' }, { label: '香蕉', value: 'b' }, { label: '<img src=x onerror=window.injected=true>', value: 'c' }] },
      { id: 'single', component: 'ChoicePicker', label: '单选', filterable: true, value: { '@path': '/single' }, options: [{ label: 'Alpha', value: 'a' }, { label: 'Beta', value: 'b' }] },
      { id: 'default', component: 'ChoicePicker', label: '默认', value: [], options: [] },
      { id: 'false', component: 'ChoicePicker', label: '关闭', filterable: false, value: [], options: [] },
      { id: 'list', component: 'List', children: { path: '/items', componentId: 'row' } },
      { id: 'row', component: 'Column', children: ['edit', 'choice'] },
      { id: 'edit', component: 'TextField', label: '更改标签', value: { '@path': 'option' } },
      { id: 'choice', component: 'ChoicePicker', label: { '@path': 'title' }, filterable: true, value: { '@path': 'chosen' }, options: [{ label: { '@path': 'option' }, value: 'x' }] },
      { id: 'submit', component: 'Button', child: 'send', action: { event: { name: 'send', context: { multi: { '@path': '/multi' }, single: { '@path': '/single' } } } } },
      { id: 'send', component: 'Text', text: '提交' }
    ] } };
    await page.evaluate(value => { window.events = []; window.addEventListener('a2ui-action', e => window.events.push(e.detail)); window.messageRenderer.render(document.querySelector('#out'), '```a2ui\n' + JSON.stringify(value) + '\n```'); }, data);
    const multi = page.getByRole('group', { name: '多选' });
    const single = page.getByRole('group', { name: '单选' });
    assert.equal(await page.getByRole('group', { name: '默认' }).getByRole('searchbox').count(), 0);
    assert.equal(await page.getByRole('group', { name: '关闭' }).getByRole('searchbox').count(), 0);
    assert.equal(await multi.getByLabel('Alpha').isChecked(), true);
    await multi.getByRole('searchbox', { name: '筛选选项' }).fill('香蕉');
    assert.equal(await multi.getByLabel('Alpha').isVisible(), false);
    await multi.getByLabel('香蕉').check();
    assert.equal(await multi.getByLabel('Alpha').isChecked(), true);
    await single.getByRole('searchbox').fill('BETA');
    await single.getByLabel('Beta').check();
    await page.getByRole('button', { name: '提交' }).click();
    assert.deepEqual(await page.evaluate(() => window.events[0].context), { multi: ['a', 'b'], single: ['b'] });
    await multi.getByRole('searchbox').fill('no matches');
    assert.equal(await multi.getByRole('status').innerText(), '没有匹配的选项');
    await multi.getByRole('searchbox').fill('');
    assert.equal(await multi.getByLabel('Alpha').isChecked(), true);
    assert.equal(await multi.getByLabel('香蕉').isChecked(), true);
    assert.equal(await multi.locator('img').count(), 0);
    assert.equal(await page.evaluate(() => window.injected), undefined);
    const rows = page.locator('.a2ui-list > .a2ui-column');
    const first = rows.nth(0), second = rows.nth(1);
    await first.getByRole('searchbox').fill('新名称');
    assert.equal(await first.getByRole('status').isVisible(), true);
    await first.getByLabel('更改标签').fill('新名称');
    assert.equal(await first.getByRole('status').isVisible(), false);
    assert.equal(await first.getByLabel('新名称').isVisible(), true);
    assert.equal(await second.getByLabel('梨子').isVisible(), true);
    assert.equal(await page.evaluate(() => window.events.length), 1);
  } finally { await app.close(); }
});
