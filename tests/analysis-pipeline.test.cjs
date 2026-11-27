'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');
const {scanStatic,analyzeEvidence}=require('../src/analysis-pipeline.cjs');
const bytes=Buffer.from('<script>fetch("/x");localStorage.setItem("a","b");setTimeout(()=>{},1)</script>');
const digest=crypto.createHash('sha256').update(bytes).digest('hex');
const sample={sample:{sha256:digest},simulated:true,scenario:'silent',truncated:false,events:[{source:'browser-observer',type:'request',timeMs:1000,url:'https://lab.invalid/c2/api?token=SECRET&entry=x'},{source:'page-hook-untrusted',type:'storage_set',timeMs:1100,key:'a',value:'private-content'}]};
const behaviorSha256='a'.repeat(64);const localSettings={providerMode:'local',baseUrl:'http://127.0.0.1:1235/v1',model:'qwen'};
test('固定字节扫描报告偏移及哈希，不自行断定恶意',()=>{const result=scanStatic(bytes);assert.equal(result.sampleSha256,digest);assert.equal(result.matches.find(x=>x.rule==='js.fetch').offset,8);assert.match(result.scope,/不能证明恶意性/);});
test('本地摘要不含存储值和敏感查询参数，未选云端则不发送',async()=>{let local,cloud=false;const result=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings,runLocal:async arg=>{local=arg;return {text:'模拟中的观察',finishReason:'stop'};},runCloud:async()=>{cloud=true;}});assert.equal(result.l2.status,'success');assert.equal(result.l3.status,'skipped');assert.equal(cloud,false);assert.equal(result.evidence.behaviorSha256,behaviorSha256);const input=JSON.stringify(local.messages);assert.doesNotMatch(input,/SECRET|private-content/);assert.match(input,/entry=x/);assert.match(input,/不可信样本/);assert.ok(result.modelInput.redactedFields>=2);});
test('云主模型用于 L2 且明确标识云端并传递密钥',async()=>{let sent;const key='primary-private-key';const result=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings:{providerMode:'cloud',baseUrl:'https://gpu.example/v1',model:'x',apiKey:key},runLocal:async arg=>{sent=arg;return {text:'结果 '+key,finishReason:'stop'};}});assert.equal(sent.settings.apiKey,key);assert.equal(sent.settings.providerMode,'cloud');assert.equal(result.l2.status,'success');assert.equal(result.l2.providerMode,'cloud');assert.doesNotMatch(JSON.stringify(result),/primary-private-key/);assert.doesNotMatch(JSON.stringify(sent.messages),/primary-private-key/);});
test('本机模式下仍验证地址，防止配置伪装成远程 L2',async()=>{let calls=0;const result=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings:{providerMode:'local',baseUrl:'https://evil.example/v1',model:'x'},runLocal:async()=>{calls++;}});assert.equal(calls,0);assert.equal(result.l2.status,'error');assert.equal(result.l1.status,'success');assert.equal(result.l15.status,'success');});
test('仅显式选择已启用云提供商；云输入隐藏配置密钥',async()=>{let sent;const row={provider:'deepseek',enabled:true,model:'test',region:'cn',apiKey:'known-super-secret'};const result=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings,cloudProvider:'deepseek',cloudProviders:[row],runLocal:async()=>({text:'输出 known-super-secret 及结论',finishReason:'stop'}),runCloud:async arg=>{sent=arg;return {text:'云模型回复',finishReason:'stop'};}});assert.equal(result.l3.status,'success');assert.doesNotMatch(sent.text,/known-super-secret/);assert.doesNotMatch(result.l2.text,/known-super-secret/);const disabled=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings,cloudProvider:'kimi',cloudProviders:[row],runLocal:async()=>({text:'本地',finishReason:'stop'}),runCloud:async()=>{throw Error('应跳过');}});assert.equal(disabled.l3.status,'skipped');});
test('模型截断或失败如实报告并阻止 L3，保留原始层',async()=>{for(const response of [{text:'部分回答',finishReason:'length'},null]){let cloud=false;const result=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings,cloudProvider:'deepseek',cloudProviders:[{provider:'deepseek',enabled:true}],runLocal:async()=>{if(!response)throw Error('secret-error');return response;},runCloud:async()=>{cloud=true;}});assert.equal(result.l1.status,'success');assert.equal(result.l15.status,'success');assert.equal(result.l2.status,response?'incomplete':'error');assert.equal(result.l3.status,'skipped');assert.equal(cloud,false);assert.doesNotMatch(JSON.stringify(result),/secret-error/);}});
test('样本哈希不一致、伪造证据哈希被拒绝',async()=>{await assert.rejects(analyzeEvidence({sampleBytes:Buffer.from('other'),behavior:sample,behaviorSha256,localSettings}),/哈希不一致/);await assert.rejects(analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256:'bad',localSettings}),/哈希无效/);});
test('摘要超出事件预算时记录遗漏数量',async()=>{const events=Array.from({length:100},(_,i)=>({type:'request',source:'browser-observer',timeMs:i,url:`https://lab.invalid/${i}`}));const result=await analyzeEvidence({sampleBytes:bytes,behavior:{...sample,events,truncated:true},behaviorSha256,localSettings,runLocal:async()=>({text:'本地',finishReason:'stop'})});assert.equal(result.l15.eventCount,100);assert.equal(result.l15.omittedEvents,88);assert.equal(result.l15.sourceTruncated,true);assert.ok(result.modelInput.omittedEvents>=88);});
test('全量采集聚合晚期重试和成功消息，不把页面探针伪装成可信事实',async()=>{
 const noise=Array.from({length:100},(_,i)=>({type:'dom_change',source:'page-hook-untrusted',timeMs:i,added:1}));
 const early=Array.from({length:20},(_,i)=>({type:'message',source:'page-hook-untrusted',timeMs:i,data:'other-sensitive-message'}));
 const attempts=[0,27000,54000,82000,109000].map(timeMs=>({type:'request',source:'browser-observer',timeMs,url:'https://lab.invalid/gate.html'}));
 const observations=[{type:'request',source:'browser-observer',timeMs:0,url:'https://lab.invalid/c2/api/visit?entry=lab.local&chain=example'},...attempts,{type:'message',source:'page-hook-untrusted',timeMs:109001,data:'__labPeOk'}];
 const behavior={...sample,scenario:'success',stub:{gatePath:'/gate.html',beaconPath:'/c2/api/visit',successMessage:'__labPeOk'},events:[...noise,...early,...observations]};let prompt='';
 const result=await analyzeEvidence({sampleBytes:bytes,behavior,behaviorSha256,localSettings,runLocal:async arg=>{prompt=arg.messages[0].content;return {text:'done',finishReason:'stop'};}});
 assert.equal(result.l15.aggregates.gate.count,5);assert.deepEqual(result.l15.aggregates.gate.timesMs,[0,27000,54000,82000,109000]);assert.equal(result.l15.aggregates.beacon.count,1);assert.equal(result.l15.aggregates.successMessage.count,1);assert.equal(result.l15.aggregates.successMessage.canBeForged,true);assert.equal(result.l15.aggregates.successMessage.source,'page-hook-untrusted');
 assert.match(prompt,/"gate":\{"path":"\/gate.html","source":"browser-observer","count":5/);assert.match(prompt,/"successMessage":\{"source":"page-hook-untrusted","count":1/);assert.doesNotMatch(prompt,/other-sensitive-message|__labPeOk/);
});
test('聚合时间序列有上限且记录遗漏与来源截断',async()=>{
 const events=Array.from({length:40},(_,i)=>({type:'request',source:'browser-observer',timeMs:i*1000,url:'https://lab.invalid/gate.html'}));
 const result=await analyzeEvidence({sampleBytes:bytes,behavior:{...sample,stub:{gatePath:'/gate.html'},events,truncated:true},behaviorSha256,localSettings,runLocal:async()=>({text:'本地',finishReason:'stop'})});
 assert.equal(result.l15.aggregates.gate.count,40);assert.equal(result.l15.aggregates.gate.timesMs.length,32);assert.equal(result.l15.aggregates.gate.omittedTimes,8);assert.equal(result.l15.aggregates.gate.sourceTruncated,true);
});

test('模型摘要包含模拟设备身份与时钟而不冒充真实设备',async()=>{
 let prompt;const behavior={...sample,identity:{userAgent:'iPhone 18.2',platform:'iPhone',locale:'zh-CN',timezone:'Asia/Shanghai',browser:'Chromium'},durationMs:120000,startTime:'2025-01-01T00:00:00Z'};
 const result=await analyzeEvidence({sampleBytes:bytes,behavior,behaviorSha256,localSettings,runLocal:async arg=>{prompt=arg.messages[0].content;return {text:'本地',finishReason:'stop'};}});
 assert.equal(result.l15.identity.realDevice,false);assert.equal(result.l15.time.durationMs,120000);assert.match(prompt,/iPhone 18\.2/);assert.match(prompt,/Asia\/Shanghai/);assert.match(prompt,/120000/);assert.match(prompt,/"realDevice":false/);
});

test('分析报告保存模型实际收到的有界证据摘要和哈希',async()=>{
 let prompt;const events=Array.from({length:50},(_,i)=>({type:'request',source:'browser-observer',timeMs:i*1000,url:'https://lab.invalid/gate.html'}));
 const result=await analyzeEvidence({sampleBytes:bytes,behavior:{...sample,stub:{gatePath:'/gate.html'},events},behaviorSha256,localSettings,runLocal:async arg=>{prompt=arg.messages[0].content;return {text:'ok',finishReason:'stop'};}});
 const json=JSON.stringify(result.modelInput.summary);assert.ok(prompt.endsWith(json));assert.equal(result.modelInput.summarySha256,crypto.createHash('sha256').update(json,'utf8').digest('hex'));assert.ok(result.modelInput.summary.l15.aggregates.gate.omittedTimes>=18);
});

test('云主密钥不会经证据摘要、模型回显或 L3 传出',async()=>{
 const primary='primary-secret-1234',secondary='secondary-secret-5678';let l2Input,l3Input;
 const behavior={...sample,identity:{userAgent:'agent '+primary},events:[{type:'request',source:'browser-observer',url:'https://example.invalid/'+primary,timeMs:1}]};
 const result=await analyzeEvidence({sampleBytes:bytes,behavior,behaviorSha256,localSettings:{providerMode:'cloud',baseUrl:'https://gpu.example/v1',model:'model',apiKey:primary},cloudProvider:'deepseek',cloudProviders:[{provider:'deepseek',enabled:true,model:'model',region:'cn',apiKey:secondary}],runLocal:async arg=>{l2Input=arg.messages;return {text:'echo '+primary+' '+secondary,finishReason:'stop'};},runCloud:async arg=>{l3Input=arg.text;return {text:'echo '+primary+' '+secondary,finishReason:'stop'};}});
 for(const text of [JSON.stringify(l2Input),l3Input,JSON.stringify(result)]){assert.doesNotMatch(text,/primary-secret-1234|secondary-secret-5678/);}
 assert.equal(result.l2.providerMode,'cloud');assert.equal(result.l3.status,'success');
});

test('云 L2 错误不可泄漏服务返回的凭据',async()=>{
 const key='primary-private-key';const result=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings:{providerMode:'cloud',baseUrl:'https://gpu.example/v1',model:'x',apiKey:key},runLocal:async()=>{throw Error('failure '+key);}});
 assert.equal(result.l2.status,'error');assert.doesNotMatch(JSON.stringify(result),/primary-private-key/);
});

test('云 L2 支持无密钥服务并拒绝不安全地址',async()=>{
 let calls=0;const runLocal=async arg=>{calls++;assert.equal(arg.settings.apiKey,'');return {text:'ok',finishReason:'stop'};};
 const valid=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings:{providerMode:'cloud',baseUrl:'https://gpu.example/v1',model:'x'},runLocal});assert.equal(valid.l2.status,'success');
 const invalid=await analyzeEvidence({sampleBytes:bytes,behavior:sample,behaviorSha256,localSettings:{providerMode:'cloud',baseUrl:'http://gpu.example/v1',model:'x'},runLocal});assert.equal(invalid.l2.status,'error');assert.equal(calls,1);
});
