'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {recoveryHistory}=require('../src/history-recovery.cjs');
test('recovery uses larger configured window but accounts for current prompt',()=>{
 const messages=[{role:'user',content:'a'.repeat(20000)},{role:'assistant',content:'b'.repeat(1000)},{role:'user',content:'current'}];
 assert.equal(recoveryHistory(messages,{context:131072}).omitted,0);
 assert.equal(recoveryHistory(messages,{context:131072,promptChars:100000}).omitted,2);
 assert.equal(recoveryHistory(messages,{}).omitted,2);
});
