'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const path=require('node:path');

test('localhost context probe filters a synthetic secret from SDK and MCP environment',{timeout:90000},async()=>{
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),80000);timer.unref();
 const child=spawn(process.execPath,[path.join(__dirname,'context-cost-probe.cjs')],{cwd:path.dirname(__dirname),stdio:['ignore','pipe','pipe'],windowsHide:true,signal:controller.signal});
 let stdout='',stderr='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
 child.stdout.on('data',text=>{stdout+=text});child.stderr.on('data',text=>{stderr+=text});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)}).finally(()=>clearTimeout(timer));
 assert.equal(code,0,stderr);assert.doesNotMatch(stdout,/CONTEXT_PROBE_VIRTUAL_SECRET_/);
 const report=JSON.parse(stdout);assert.match(report.notice,/not tokens/);
 assert.deepEqual(report.scenarios.map(x=>x.scenario),['base','cli','synthetic_mcp']);
 for(const scenario of report.scenarios){assert.ok(scenario.requests.length>0);for(const req of scenario.requests)for(const key of ['instructions_bytes','input_bytes','tools_bytes','tool_count'])assert.ok(Number.isSafeInteger(req[key])&&req[key]>=0);}
});
