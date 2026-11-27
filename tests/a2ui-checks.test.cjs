'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

test('renderer blocks unverified checks without discarding input', { timeout: 30000 }, async () => {
  const app = await electron.launch({ executablePath: require('../src/runtime-paths.cjs').electronPath(), args: [path.resolve('tests/renderer-fixture.cjs')] });
  try {
    const page = await app.firstWindow();
    for (const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', 'node_modules/dompurify/dist/purify.min.js', 'renderer/message-renderer.js']) await page.addScriptTag({ path: path.resolve(file) });
    const rule = [{ condition: { '@call': 'neverExecute', args: { value: { '@path': '/value' } } }, message: 'not a verified result' }];
    const defaults = {
      TextField: { label: '字段', value: { '@path': '/value' } },
      CheckBox: { label: '复选', value: { '@path': '/flag' } },
      ChoicePicker: { label: '选项', value: { '@path': '/choices' }, options: [{ label: '甲', value: 'a' }] },
      Slider: { label: '滑块', value: { '@path': '/number' }, max: 10 },
      DateTimeInput: { label: '日期', value: { '@path': '/date' }, enableDate: true },
      Button: { child: 'label', action: { event: { name: 'click' } } }
    };
    for (const [component, props] of Object.entries(defaults)) {
      const surface = { version: '1.0', createSurface: { surfaceId: component, dataModel: { value: '', flag: false, choices: [], number: 0, date: '' }, components: [
        { id: 'root', component: 'Column', children: ['target', 'submit'] },
        { id: 'target', component, ...props, '@checks': rule },
        { id: 'submit', component: 'Button', child: 'label', action: { event: { name: 'submit' } } },
        { id: 'label', component: 'Text', text: '提交' }
      ] } };
      await page.evaluate(data => window.messageRenderer.render(document.querySelector('#out'), '```a2ui\n' + JSON.stringify(data) + '\n```'), surface);
      assert.match(await page.getByRole('status').innerText(), /校验尚未执行/);
      assert.equal(await page.getByRole('button', { name: '提交' }).last().isDisabled(), true, component);
    }
    for (const checks of [null, false, {}, 'invalid', rule]) {
      for (const prop of ['@checks', 'checks']) {
        const surface = { version: '1.0', createSurface: { surfaceId: 's', components: [
          { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'submit' } }, [prop]: checks },
          { id: 'label', component: 'Text', text: '提交' }
        ] } };
        await page.evaluate(data => window.messageRenderer.render(document.querySelector('#out'), '```a2ui\n' + JSON.stringify(data) + '\n```'), surface);
        assert.equal(await page.getByRole('button', { name: '提交' }).isDisabled(), true, prop);
      }
    }
    const safe = { version: '1.0', createSurface: { surfaceId: 'safe', components: [
      { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'safe' } }, '@checks': [], checks: [] },
      { id: 'label', component: 'Text', text: '正常' }
    ] } };
    const blocked = { version: '1.0', createSurface: { surfaceId: 'blocked', dataModel: { value: '初值', items: ['x'] }, components: [
      { id: 'root', component: 'Column', children: ['field', 'list', 'modal', 'submit'] },
      { id: 'field', component: 'TextField', label: '草稿', value: { '@path': '/value' }, '@checks': rule },
      { id: 'list', component: 'List', children: { path: '/items', componentId: 'row' } },
      { id: 'row', component: 'TextField', label: '列表项', value: { '@path': '' } },
      { id: 'modal', component: 'Modal', trigger: 'open', content: 'inside' },
      { id: 'open', component: 'Button', child: 'openText', action: { event: { name: 'open' } } },
      { id: 'openText', component: 'Text', text: '打开' },
      { id: 'inside', component: 'Button', child: 'insideText', action: { event: { name: 'inside' } } },
      { id: 'insideText', component: 'Text', text: '内部操作' },
      { id: 'submit', component: 'Button', child: 'submitText', action: { event: { name: 'submit', context: { value: { '@path': '/value' } } } } },
      { id: 'submitText', component: 'Text', text: '提交' }
    ] } };
    await page.evaluate(({ safe, blocked }) => {
      const out = document.querySelector('#out'); out.replaceChildren(); window.ctx = window.messageRenderer.createContext(); window.actions = [];
      out.addEventListener('a2ui-action', event => { window.actions.push(event.detail.name); event.detail.commit(); });
      for (const data of [safe, blocked]) { const el = document.createElement('div'); out.append(el); window.messageRenderer.render(el, '```a2ui\n' + JSON.stringify(data) + '\n```', window.ctx); }
    }, { safe, blocked });
    await page.getByLabel('草稿').fill('未提交草稿');
    await page.getByLabel('列表项').fill('列表草稿');
    await page.getByRole('button', { name: '正常' }).click();
    await page.getByRole('button', { name: '打开' }).click();
    assert.equal(await page.getByRole('dialog').isVisible(), true);
    assert.equal(await page.getByRole('button', { name: '内部操作' }).isDisabled(), true);
    await page.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '提交' }).evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    assert.deepEqual(await page.evaluate(() => window.actions), ['safe']);
    await page.evaluate(() => {
      const el = document.createElement('div'); document.querySelector('#out').append(el);
      const update = { version: '1.0', updateComponents: { surfaceId: 'blocked', components: [{ id: 'field', component: 'TextField', label: '草稿', value: { '@path': '/value' }, '@checks': [] }] } };
      window.messageRenderer.render(el, '```a2ui\n' + JSON.stringify(update) + '\n```', window.ctx);
    });
    assert.equal(await page.getByRole('status').count(), 0);
    assert.equal(await page.getByLabel('草稿').inputValue(), '未提交草稿');
    assert.equal(await page.getByLabel('列表项').inputValue(), '列表草稿');
    await page.getByRole('button', { name: '提交' }).click();
    assert.deepEqual(await page.evaluate(() => window.actions), ['safe', 'submit']);
    assert.equal(await page.evaluate(() => window.neverExecute), undefined);
  } finally { await app.close(); }
});
