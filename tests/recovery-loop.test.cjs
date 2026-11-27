'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createRecoveryTick}=require('../src/recovery-loop.cjs');
test('恢复检查暂时失败后继续重试并报告恢复结果',async()=>{
 let calls=0,errors=0,recovered=0;
 const tick=createRecoveryTick({recover:async()=>{if(++calls===1)throw Error('temporary');return ['task'];},onError:()=>errors++,onRecovered:()=>recovered++});
 await tick();await tick();assert.equal(calls,2);assert.equal(errors,1);assert.equal(recovered,1);
});
test('恢复检查未完成时不会重叠',async()=>{
 let calls=0,release;const pending=new Promise(r=>release=r);
 const tick=createRecoveryTick({recover:async()=>{calls++;await pending;return [];},onError:()=>{},onRecovered:()=>{}});
 const first=tick();await tick();assert.equal(calls,1);release();await first;
});
