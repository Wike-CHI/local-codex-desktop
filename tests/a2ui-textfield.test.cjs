'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

test('A2UI TextField placeholders and labels track scoped data without losing drafts', { timeout: 30000 }, async () => {
  const app = await electron.launch({ executablePath: require('../src/runtime-paths.cjs').electronPath(), args: [path.resolve('tests/renderer-fixture.cjs')] });
  try {
    const page = await app.firstWindow();
    for (const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', 'node_modules/dompurify/dist/purify.min.js', 'renderer/message-renderer.js']) await page.addScriptTag({ path: path.resolve(file) });
    const surface = { version: '1.0', createSurface: { surfaceId: 'fields', dataModel: { items: [
      { title: '第一项', hint: '请输入第一项', value: '初值一' },
      { title: '第二项', hint: '请输入第二项', value: '初值二' }
    ] }, components: [
      { id: 'root', component: 'Column', children: ['static', 'missing', 'items'] },
      { id: 'static', component: 'TextField', label: '静态', placeholder: '静态提示', value: '' },
      { id: 'missing', component: 'TextField', label: '没有提示', value: '' },
      { id: 'items', component: 'List', children: { path: '/items', componentId: 'row' } },
      { id: 'row', component: 'Column', children: ['title', 'hint', 'field', 'literal'] },
      { id: 'title', component: 'TextField', label: '更改标签', value: { '@path': 'title' } },
      { id: 'hint', component: 'TextField', label: '更改提示', value: { '@path': 'hint' } },
      { id: 'field', component: 'TextField', label: { '@path': 'title' }, placeholder: { '@path': 'hint' }, value: { '@path': 'value' } },
      { id: 'literal', component: 'TextField', label: { '@path': 'title' }, placeholder: { '@path': 'hint' }, value: '静态初值' }
    ] } };
    await page.evaluate(data => window.messageRenderer.render(document.querySelector('#out'), '```a2ui\n' + JSON.stringify(data) + '\n```'), surface);
    assert.equal(await page.getByLabel('静态', { exact: true }).getAttribute('placeholder'), '静态提示');
    assert.equal(await page.getByLabel('没有提示', { exact: true }).getAttribute('placeholder'), '');
    const rows = page.locator('.a2ui-list > .a2ui-column');
    const first = rows.nth(0), second = rows.nth(1);
    const draft = first.getByLabel('第一项', { exact: true }).nth(0);
    assert.equal(await draft.getAttribute('placeholder'), '请输入第一项');
    await draft.fill('保留我的草稿');
    const literal = first.getByLabel('第一项', { exact: true }).nth(1);
    await literal.fill('保留静态值草稿');
    await first.getByLabel('更改标签').fill('<img src=x onerror=window.injected=true>');
    await first.getByLabel('更改提示').fill('<script>window.injected=true</script>');
    const changed = first.locator('label').nth(2);
    assert.equal(await changed.locator('span').textContent(), '<img src=x onerror=window.injected=true>');
    assert.equal(await changed.locator('input').getAttribute('placeholder'), '<script>window.injected=true</script>');
    assert.equal(await changed.locator('input').inputValue(), '保留我的草稿');
    const changedLiteral = first.locator('label').nth(3);
    assert.equal(await changedLiteral.locator('input').inputValue(), '保留静态值草稿');
    assert.equal(await changedLiteral.locator('input').getAttribute('placeholder'), '<script>window.injected=true</script>');
    assert.equal(await changed.locator('img, script').count(), 0);
    assert.equal(await page.evaluate(() => window.injected), undefined);
    assert.equal(await second.getByLabel('第二项', { exact: true }).nth(0).getAttribute('placeholder'), '请输入第二项');
    assert.equal(await second.getByLabel('第二项', { exact: true }).nth(0).inputValue(), '初值二');
    await first.getByLabel('更改提示').fill('x'.repeat(2100));
    assert.equal((await changed.locator('input').getAttribute('placeholder')).length, 2048);
    assert.equal(await changedLiteral.locator('input').inputValue(), '保留静态值草稿');
    const serverUpdate = { version: '1.0', updateDataModel: { surfaceId: 'fields', path: '/other', value: '无关更新' } };
    await page.evaluate(data => {
      const target = document.createElement('div');
      target.id = 'server-test';
      document.body.append(target);
      window.serverContext = window.messageRenderer.createContext();
      window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(data) + '\n```', window.serverContext);
    }, surface);
    assert.equal(await page.locator('#server-test').getByLabel('第二项', { exact: true }).nth(0).inputValue(), '初值二');
    await page.locator('#server-test').getByLabel('第二项', { exact: true }).nth(1).fill('重放后保留');
    await page.evaluate(update => {
      const target = document.createElement('div');
      target.id = 'server-update';
      document.body.append(target);
      window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(update) + '\n```', window.serverContext);
    }, serverUpdate);
    assert.equal(await page.locator('#server-update').getByLabel('第二项', { exact: true }).nth(0).inputValue(), '初值二');
    assert.equal(await page.locator('#server-update').getByLabel('第二项', { exact: true }).nth(1).inputValue(), '重放后保留');
    await page.evaluate(() => {
      const target = document.createElement('div'); target.id = 'server-value'; document.body.append(target);
      const update = { version: '1.0', updateDataModel: { surfaceId: 'fields', path: '/items/1/value', value: '服务器新值' } };
      window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(update) + '\n```', window.serverContext);
    });
    assert.equal(await page.locator('#server-value').getByLabel('第二项', { exact: true }).nth(0).inputValue(), '服务器新值');
    await page.evaluate(data => {
      const target = document.createElement('div');
      target.id = 'server-recreate';
      document.body.append(target);
      const deleted = { version: '1.0', deleteSurface: { surfaceId: 'fields' } };
      window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(deleted) + '\n' + JSON.stringify(data) + '\n```', window.serverContext);
    }, surface);
    assert.equal(await page.locator('#server-recreate').getByLabel('第二项', { exact: true }).nth(1).inputValue(), '静态初值');
    const listSurface = { version: '1.0', createSurface: { surfaceId: 'list-test', dataModel: { selected: ['a'] }, components: [
      { id: 'root', component: 'Column', children: ['picker', 'list', 'submit'] },
      { id: 'picker', component: 'ChoicePicker', label: '项目', variant: 'multipleSelection', value: { '@path': '/selected' }, options: [{ label: '甲', value: 'a' }, { label: '乙', value: 'b' }] },
      { id: 'list', component: 'List', children: { path: '/selected', componentId: 'field' } },
      { id: 'field', component: 'TextField', label: '静态草稿', value: '初值' },
      { id: 'submit', component: 'Button', child: 'submitText', action: { event: { name: 'submit' } } },
      { id: 'submitText', component: 'Text', text: '提交' }
    ] } };
    await page.evaluate(data => {
      const target = document.createElement('div'); target.id = 'list-test'; document.body.append(target);
      target.addEventListener('a2ui-action', event => event.detail.commit());
      window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(data) + '\n```');
    }, listSurface);
    await page.locator('#list-test').getByLabel('静态草稿').fill('列表草稿');
    await page.locator('#list-test').getByLabel('乙').check();
    assert.equal(await page.locator('#list-test').getByLabel('静态草稿').nth(0).inputValue(), '初值');
    assert.equal(await page.locator('#list-test').getByLabel('静态草稿').nth(1).inputValue(), '初值');
    assert.equal(await page.locator('#list-test').getByRole('button', { name: '提交' }).isDisabled(), true);
    await page.locator('#list-test').getByRole('button', { name: '丢弃隔离草稿' }).click();
    await page.locator('#list-test').getByRole('button', { name: '提交' }).click();
    await page.locator('#list-test').getByLabel('乙').uncheck();
    assert.equal(await page.locator('#list-test').getByLabel('静态草稿').inputValue(), '初值');
    const orderedSurface = structuredClone(listSurface);
    orderedSurface.createSurface.surfaceId = 'ordered';
    orderedSurface.createSurface.dataModel.selected = ['a', 'b', 'c'];
    await page.evaluate(data => {
      window.orderedContext = window.messageRenderer.createContext();
      window.nextOrdered = message => {
        const target = document.createElement('div'); target.className = 'ordered-message'; document.body.append(target);
        window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(message) + '\n```', window.orderedContext);
      };
      window.nextOrdered(data);
    }, orderedSurface);
    const fields = () => page.locator('.ordered-message').last().getByLabel('静态草稿');
    const updateList = values => page.evaluate(value => window.nextOrdered({ version: '1.0', updateDataModel: { surfaceId: 'ordered', path: '/selected', value } }), values);
    await fields().nth(0).fill('甲的草稿');
    await fields().nth(1).fill('乙的草稿');
    await updateList(['b', 'c']);
    assert.deepEqual(await fields().evaluateAll(nodes => nodes.map(n => n.value)), ['初值', '初值']);
    await page.locator('.ordered-message').last().getByRole('button',{name:'丢弃隔离草稿'}).click();
    await fields().nth(0).fill('乙的新草稿');
    await updateList(['c', 'b']);
    assert.deepEqual(await fields().evaluateAll(nodes => nodes.map(n => n.value)), ['初值', '初值']);
    const records = { version: '1.0', createSurface: { surfaceId: 'records', dataModel: { items: [{ name: '甲', value: '原甲', note: '' }, { name: '乙', value: '原乙', note: '' }] }, components: [
      { id: 'root', component: 'List', children: { path: '/items', componentId: 'row' } },
      { id: 'row', component: 'Column', children: ['name', 'value', 'literal'] },
      { id: 'name', component: 'Text', text: { '@path': 'name' } },
      { id: 'value', component: 'TextField', label: '绑定草稿', value: { '@path': 'value' } },
      { id: 'literal', component: 'TextField', label: '静态草稿', value: '初值' }
    ] } };
    await page.evaluate(data => {
      window.recordContext = window.messageRenderer.createContext();
      window.recordMessage = msg => { const target = document.createElement('div'); target.className = 'record-message'; document.body.append(target); window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(msg) + '\n```', window.recordContext); };
      window.recordMessage(data);
    }, records);
    const recordInputs = label => page.locator('.record-message').last().getByLabel(label);
    const updateRecords = (path, value) => page.evaluate(({ path, value }) => window.recordMessage({ version: '1.0', updateDataModel: { surfaceId: 'records', path, value } }), { path, value });
    await recordInputs('绑定草稿').nth(0).fill('甲的绑定草稿');
    await recordInputs('静态草稿').nth(1).fill('乙的静态草稿');
    await updateRecords('/items/1/note', '普通字段更新');
    assert.equal(await recordInputs('绑定草稿').nth(0).inputValue(), '甲的绑定草稿');
    assert.equal(await recordInputs('静态草稿').nth(1).inputValue(), '乙的静态草稿');
    await updateRecords('/items', [{ name: '乙', value: '原乙', note: '' }]);
    assert.equal(await recordInputs('绑定草稿').inputValue(), '原乙');
    assert.equal(await recordInputs('静态草稿').inputValue(), '初值');
    await updateRecords('/items', [{ name: '甲', value: '原甲' }, { name: '乙', value: '原乙' }]);
    await page.locator('.record-message').last().getByRole('button',{name:'丢弃隔离草稿'}).click();
    await recordInputs('绑定草稿').nth(0).fill('重排前甲的草稿');
    await updateRecords('/items', [{ name: '乙', value: '原乙' }, { name: '甲', value: '原甲' }]);
    assert.deepEqual(await recordInputs('绑定草稿').evaluateAll(nodes => nodes.map(n => n.value)), ['原乙', '原甲']);
    const scalar = { version: '1.0', createSurface: { surfaceId: 'scalar', dataModel: { items: ['原值'] }, components: [
      { id: 'root', component: 'List', children: { path: '/items', componentId: 'field' } },
      { id: 'field', component: 'TextField', label: '标量', value: { '@path': '' } }
    ] } };
    await page.evaluate(data => {
      window.scalarContext = window.messageRenderer.createContext();
      window.scalarMessage = msg => { const target = document.createElement('div'); target.className = 'scalar-message'; document.body.append(target); window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(msg) + '\n```', window.scalarContext); };
      window.scalarMessage(data);
    }, scalar);
    await page.locator('.scalar-message').last().getByLabel('标量').fill('编辑后的值');
    await page.evaluate(() => window.scalarMessage({ version: '1.0', updateDataModel: { surfaceId: 'scalar', path: '/unrelated', value: 1 } }));
    assert.equal(await page.locator('.scalar-message').last().getByLabel('标量').inputValue(), '编辑后的值');
    const nested = { version: '1.0', createSurface: { surfaceId: 'nested', dataModel: { items: [['a']] }, components: [
      { id: 'root', component: 'List', children: { path: '/items', componentId: 'row' } },
      { id: 'row', component: 'Column', children: ['choices', 'field'] },
      { id: 'choices', component: 'ChoicePicker', label: '集合', variant: 'multipleSelection', value: { '@path': '' }, options: [{ label: '选甲', value: 'a' }, { label: '选乙', value: 'b' }] },
      { id: 'field', component: 'TextField', label: '集合草稿', value: '初值' }
    ] } };
    await page.evaluate(data => {
      window.nestedContext = window.messageRenderer.createContext();
      window.nestedMessage = msg => { const target = document.createElement('div'); target.className = 'nested-message'; document.body.append(target); window.messageRenderer.render(target, '```a2ui\n' + JSON.stringify(msg) + '\n```', window.nestedContext); };
      window.nestedMessage(data);
    }, nested);
    await page.locator('.nested-message').last().getByLabel('集合草稿').fill('旧集合草稿');
    await page.locator('.nested-message').last().getByLabel('选乙').check();
    assert.equal(await page.locator('.nested-message').last().getByLabel('集合草稿').inputValue(), '初值');
    assert.equal(await page.locator('.nested-message').last().getByLabel('选乙').isChecked(), true);
    await page.evaluate(() => window.nestedMessage({ version: '1.0', updateDataModel: { surfaceId: 'nested', path: '/unrelated', value: 1 } }));
    assert.equal(await page.locator('.nested-message').last().getByLabel('选乙').isChecked(), true);
    await page.locator('.ordered-message').last().getByRole('button',{name:'丢弃隔离草稿'}).click();
    await fields().nth(1).fill('乙再次编辑');
    await updateList(['c']);
    await updateList(['c', 'b']);
    assert.deepEqual(await fields().evaluateAll(nodes => nodes.map(n => n.value)), ['初值', '初值']);
  } finally { await app.close(); }
});
