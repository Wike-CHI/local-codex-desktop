'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { budgetMessages } = require('../src/context-budget.cjs');
const user = content => ({ role: 'user', content });
const assistant = content => ({ role: 'assistant', content });

test('按完整轮次保留最近历史，中文当前消息不被截断', () => {
  const messages = [user('旧'.repeat(90)), assistant('旧回复'.repeat(30)), user('近期问题'), assistant('近期答复'), user('最新问题')];
  const result = budgetMessages(messages, { maxChars: 140 });
  assert.deepEqual(result.messages, messages.slice(2));
  assert.equal(result.droppedMessages, 2);
  assert.ok(result.usedChars <= 140);
});

test('旧附件被移除而当前附件被保留，且原始记录不变', () => {
  const messages = [{ ...user('上次'), attachments: ['old.png'] }, assistant('好'), { ...user('本次'), attachments: ['new.png'] }];
  const before = structuredClone(messages);
  const result = budgetMessages(messages, { maxChars: 1000, currentAttachmentChars: 20 });
  assert.deepEqual(result.messages[0].attachments, []);
  assert.deepEqual(result.messages.at(-1).attachments, ['new.png']);
  assert.equal(result.droppedAttachments, 1);
  assert.deepEqual(messages, before);
});

test('当前输入或附件预算过大时明确报错', () => {
  assert.throws(() => budgetMessages([user('过长'.repeat(100))], { maxChars: 40 }), /当前消息和附件超过/);
  assert.throws(() => budgetMessages([user('你好')], { maxChars: 40, currentAttachmentChars: 100 }), /当前消息和附件超过/);
});

test('保留上一条未完成的用户请求以支持继续', () => {
  const result = budgetMessages([user('第一问'), assistant('回答'), user('失败的请求'), user('当前请求')], { maxChars: 1000 });
  assert.deepEqual(result.messages.map(m => m.content), ['第一问', '回答', '失败的请求', '当前请求']);
  assert.equal(result.droppedMessages, 0);
  assert.throws(() => budgetMessages([user('很长'.repeat(100)),user('继续')], { maxChars: 70 }), /上一条未完成/);
});

test('预算不够时不跨过近期轮次拼接更旧的内容', () => {
  const messages = [user('旧'), assistant('短'), user('近期'.repeat(200)), assistant('长'), user('当前')];
  const result = budgetMessages(messages, { maxChars: 100 });
  assert.deepEqual(result.messages, [messages.at(-1)]);
  assert.equal(result.droppedMessages, 4);
});

test('不接受缺失当前用户消息或无效预算', () => {
  assert.throws(() => budgetMessages([assistant('回答')], { maxChars: 100 }), /最后一条/);
  assert.throws(() => budgetMessages([user('问题')], { maxChars: 0 }), /正整数/);
});

test('连续失败时保留所有未完成问题，缺失原附件则要求重新添加',()=>{
  const result=budgetMessages([user('原问题'),user('继续'),user('重试')],{maxChars:1000});
  assert.deepEqual(result.messages.map(m=>m.content),['原问题','继续','重试']);
  assert.throws(()=>budgetMessages([{...user('阅读报告'),attachments:['a.txt']},user('继续')],{maxChars:1000}),/重新添加附件/);
  const res=budgetMessages([{...user('阅读报告'),attachments:['a.txt']},{...user('继续'),attachments:['b.txt']}],{maxChars:1000});
  assert.equal(res.messages.length,2);
});

test('有预算时保留历史附件，不足时明确计数省略',()=>{
  const messages=[{...user('前文'),attachments:['old.txt']},assistant('收到'),user('继续')];
  const kept=budgetMessages(messages,{maxChars:1000,attachmentCost:()=>100});
  assert.deepEqual(kept.messages[0].attachments,['old.txt']);
  assert.equal(kept.droppedAttachments,0);
  const dropped=budgetMessages(messages,{maxChars:150,attachmentCost:()=>100});
  assert.deepEqual(dropped.messages[0].attachments,[]);
  assert.equal(dropped.droppedAttachments,1);
});

test('interrupted and length responses keep all unfinished user turns and attachments',()=>{
 const m=[user('old'),assistant('done'),{...user('first'),attachments:['pending.txt']},{role:'assistant',content:'partial',interrupted:true},user('second'),{role:'assistant',content:'short',finishReason:'length'},user('continue')];
 const result=budgetMessages(m,{maxChars:1000,attachmentCost:()=>20});assert.deepEqual(result.messages.map(x=>x.content),m.map(x=>x.content));assert.deepEqual(result.messages[2].attachments,['pending.txt']);
 assert.throws(()=>budgetMessages(m,{maxChars:1000,attachmentCost:()=>null}),/附件不可用/);
 assert.throws(()=>budgetMessages(m,{maxChars:90,attachmentCost:()=>20}),/未完成/);
 const completed=[user('old'),{role:'assistant',content:'partial',interrupted:true},user('solved'),assistant('done'),user('new')];
 assert.deepEqual(budgetMessages(completed,{maxChars:120}).messages.map(x=>x.content),['solved','done','new']);
});

test('selection measures history linearly for thousands of turns',()=>{
 const messages=[];for(let i=0;i<8000;i++)messages.push(user('u'),assistant('a'));messages.push(user('latest'));let count=0;
 const result=budgetMessages(messages,{maxChars:1000000,measureMessage:m=>{count++;return m.content.length+40;}});assert.equal(result.messages.length,messages.length);assert.ok(count<=messages.length*2);
});
