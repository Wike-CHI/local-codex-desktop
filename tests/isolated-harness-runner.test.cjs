'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBoundedBuffer,harnessEnvironment,resolveIdentity,runIsolatedDetonation}=require('../src/isolated-harness-runner.cjs');
test('分片字节流保留跨边界 UTF-8 字符并按字节限制输出',()=>{
 const value=JSON.stringify({event:'中文事件🌐'});const bytes=Buffer.from(value,'utf8');const output=createBoundedBuffer(bytes.length);
 for(const byte of bytes)output.push(Buffer.from([byte]));
 assert.equal(output.text(),value);assert.deepEqual(JSON.parse(output.text()),{event:'中文事件🌐'});
 assert.throws(()=>output.push(Buffer.from([0])),/输出过大/);
});
test('unverified identity fails before spawning the sample',async()=>{
 let spawned=false;
 await assert.rejects(runIsolatedDetonation({}, {platform:'win32',env:{LOCAL_CODEX_KALI_USER:'sandbox'},run:async()=>({stdout:'0\n'}),spawnProcess:()=>{spawned=true;}}),/非零 UID\/GID/);
 assert.equal(spawned,false);
});
test('sample runs with verified numeric identity and no arbitrary browser mount',async()=>{
 const {EventEmitter}=require('node:events');let argsSeen;
 const run=async(_command,args)=>({stdout:args.includes('/usr/bin/id')?'1001\n':args.includes('/usr/bin/getent')?'sandbox:x:1002:\n':'/workspace\n'});
 const spawnProcess=(_command,args)=>{argsSeen=args;const child=new EventEmitter();child.stdin=new EventEmitter();child.stdin.end=()=>queueMicrotask(()=>{child.stdout.emit('data',Buffer.from('{}'));child.emit('close',0);});child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>{};return child;};
 await runIsolatedDetonation({}, {platform:'win32',env:{LOCAL_CODEX_KALI_USER:'sandbox'},run,spawnProcess});
 assert.ok(argsSeen.includes('--reuid=1001'));assert.ok(argsSeen.includes('--regid=1002'));assert.ok(argsSeen.includes('--clear-groups'));assert.ok(!argsSeen.includes('--init-groups'));assert.ok(!argsSeen.includes('/browser'));
});
test('Kali configuration requires a named user and rejects arbitrary browser mounts',()=>{
 const env={LOCAL_CODEX_KALI_USER:'sandbox'};
 assert.deepEqual(harnessEnvironment(env),{distro:'kali-linux',user:'sandbox',group:'sandbox'});
 for(const changed of [{LOCAL_CODEX_KALI_USER:'root'},{LOCAL_CODEX_KALI_USER:'-u root'},{LOCAL_CODEX_KALI_GROUP:'root'},{LOCAL_CODEX_KALI_CHROMIUM:'/run'},{LOCAL_CODEX_KALI_CHROMIUM:'/home/sandbox'},{LOCAL_CODEX_KALI_CHROMIUM:'/usr/lib/chromium'},{LOCAL_CODEX_KALI_DISTRO:'kali\nmalicious'}])assert.throws(()=>harnessEnvironment({...env,...changed}));
 assert.throws(()=>harnessEnvironment({}),/LOCAL_CODEX_KALI_USER/);
});
test('Kali identity resolves numeric nonzero UID and GID before execution',async()=>{
 const calls=[];const run=async(command,args,options)=>{calls.push({command,args,options});return {stdout:args.includes('/usr/bin/id')?'1001\n':'sandbox:x:1002:\n'};};
 assert.deepEqual(await resolveIdentity({distro:'kali-linux',user:'sandbox',group:'sandbox',run}),{uid:1001,gid:1002});
 assert.deepEqual(calls.map(x=>x.args.slice(-3)),[['-u','--','sandbox'],['/usr/bin/getent','group','sandbox']]);
 for(const [uid,record] of [['0','sandbox:x:1002:'],['1001','sandbox:x:0:'],['1001','other:x:1002:'],['bad','sandbox:x:1002:']]){
  await assert.rejects(resolveIdentity({distro:'kali-linux',user:'sandbox',group:'sandbox',run:async(_c,args)=>({stdout:args.includes('/usr/bin/id')?uid:record})}),/非零 UID\/GID/);
 }
 await assert.rejects(resolveIdentity({distro:'kali-linux',user:'sandbox',group:'sandbox',run:async()=>{throw Error('timeout');}}),/非零 UID\/GID/);
});
