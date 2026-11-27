'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {threadOptions} = require('../src/thread-options.cjs');

test('full access SDK command can read a separate test directory and reach a local HTTP server', {timeout:45000}, async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.full-access-sdk-'));
  const workspace = path.join(root, 'workspace');
  const outside = path.join(root, 'outside');
  const home = path.join(root, 'home');
  for (const dir of [workspace, outside, home]) fs.mkdirSync(dir);
  const fixture = path.join(outside, 'fixture.txt');
  fs.writeFileSync(fixture, 'OUTSIDE_FIXTURE_OK');
  let served = 0, requests = 0, offered = false;
  const httpServer = http.createServer((req, res) => { served++; res.writeHead(200, {'content-type':'text/plain; charset=utf-8'}); res.end('LOCAL_HTTP_OK'); });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${httpServer.address().port}/probe`;
  const psQuote = value => `'${value.replaceAll("'", "''")}'`;
  const cmd = `Get-Content -LiteralPath ${psQuote(fixture)}; (Invoke-WebRequest -UseBasicParsing -Uri ${psQuote(url)}).Content`;
  const model = http.createServer(async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    const request = JSON.parse(data); requests++;
    offered ||= (request.tools || []).some(t => t.name === 'exec_command');
    const item = requests === 1
      ? {type:'function_call', call_id:'call1', name:'exec_command', arguments:JSON.stringify({cmd})}
      : {type:'message', role:'assistant', id:'m', content:[{type:'output_text', text:'done'}]};
    const events = [{type:'response.created', response:{id:`r${requests}`}},
      {type:'response.output_item.done', item},
      {type:'response.completed', response:{id:`r${requests}`, usage:{input_tokens:1, output_tokens:1, total_tokens:2}}}];
    res.writeHead(200, {'content-type':'text/event-stream'});
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  try {
    const {Codex} = await import('@openai/codex-sdk');
    const client = new Codex({env:{...process.env, CODEX_HOME:home}, config:{
      features:{shell_tool:true, unified_exec:true}, model_provider:'test_local',
      model_providers:{test_local:{name:'Test', base_url:`http://127.0.0.1:${model.address().port}/v1`, wire_api:'responses', requires_openai_auth:false}},
    }});
    const thread = client.startThread(threadOptions({model:'test', workspace, sandbox:'danger-full-access'}));
    const {events} = await thread.runStreamed('Run the fixture test.', {signal:AbortSignal.timeout(35000)});
    let output = '', done = false;
    for await (const event of events) {
      if (event.type === 'turn.failed') throw new Error(event.error.message);
      if (event.type === 'item.completed' && event.item.type === 'command_execution') output += event.item.aggregated_output || '';
      if (event.type === 'turn.completed') done = true;
    }
    assert.ok(offered, 'exec_command must be available when CLI is enabled');
    assert.match(output, /OUTSIDE_FIXTURE_OK/);
    assert.match(output, /LOCAL_HTTP_OK/);
    assert.equal(served, 1);
    assert.ok(done);
  } finally {
    await new Promise(resolve => model.close(resolve));
    await new Promise(resolve => httpServer.close(resolve));
    await new Promise(resolve => setTimeout(resolve, 800));
    try { fs.rmSync(root, {recursive:true, force:true}); } catch {}
  }
});
