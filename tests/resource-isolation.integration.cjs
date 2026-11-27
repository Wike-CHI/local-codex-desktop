'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');const exec=promisify(execFile);
const enabled=process.platform==='win32';
async function scope(properties,command){return await exec('wsl.exe',['-d','kali-linux','-u','root','--exec','/usr/bin/systemd-run','--quiet','--scope',...properties.map(p=>'--property='+p),'--','/usr/bin/setpriv','--reuid=wike','--regid=wike','--init-groups','--no-new-privs','--',...command],{timeout:20000,windowsHide:true,maxBuffer:1024*1024});}
test('Kali 临时 scope 强制内存限制，超额任务被终止', {skip:!enabled,timeout:25000},async()=>{
 let error;try{await scope(['MemoryMax=96M','MemorySwapMax=0','OOMPolicy=kill'],['/usr/bin/python3','-c','import sys; print("START",flush=True); x=bytearray(256*1024*1024); print("UNEXPECTED",flush=True)']);}catch(e){error=e;}
 assert.ok(error,'预期超额内存被操作系统终止');assert.match(error.stdout||'',/START/);assert.doesNotMatch(error.stdout||'',/UNEXPECTED/);
});
test('Kali 临时 scope 强制进程数限制', {skip:!enabled,timeout:25000},async()=>{
 const script='import os,time,errno\np=[]\ntry:\n for _ in range(100):\n  try: n=os.fork()\n  except OSError as e:\n   print("LIMIT",e.errno,flush=True); break\n  if n==0: time.sleep(5); os._exit(0)\n  p.append(n)\nfinally:\n for n in p:\n  try: os.kill(n,9)\n  except ProcessLookupError: pass\n for n in p: os.waitpid(n,0)';
 const result=await scope(['TasksMax=24'],['/usr/bin/python3','-c',script]);assert.match(result.stdout,/LIMIT 11/);
});
test('bubblewrap 临时文件系统强制容量限制', {skip:!enabled,timeout:25000},async()=>{
 const script='import errno\nfor p in ("/outside","/dev/outside"):\n try: open(p,"wb"); print("UNEXPECTED-WRITE")\n except OSError as e: print("READONLY",e.errno)\ntry:\n f=open("/tmp/probe","wb"); f.write(b"x"*(4*1024*1024)); f.close(); print("UNEXPECTED")\nexcept OSError as e: print("LIMIT",e.errno)';
 const command=['/usr/bin/bwrap','--unshare-all','--die-with-parent','--ro-bind','/usr','/usr','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--symlink','usr/bin','/bin','--proc','/proc','--dev','/dev','--size','1048576','--tmpfs','/tmp','--remount-ro','/dev','--remount-ro','/','--','/usr/bin/python3','-c',script];
 const result=await scope(['MemoryMax=128M','MemorySwapMax=0','TasksMax=32'],command);assert.match(result.stdout,/LIMIT 28/);assert.equal((result.stdout.match(/READONLY 30/g)||[]).length,2);assert.doesNotMatch(result.stdout,/UNEXPECTED/);
});

test('取消结束本次 scope 与其后代进程', {skip:!enabled,timeout:30000},async()=>{
 const {runIsolatedDetonation}=require('../src/isolated-harness-runner.cjs');
 const list=async()=>{const r=await exec('wsl.exe',['-d','kali-linux','-u','root','--exec','/usr/bin/systemctl','list-units','--no-legend','--plain','--type=scope','--state=active,activating','local-codex-harness-*.scope'],{timeout:5000,windowsHide:true});return new Set((r.stdout.match(/local-codex-harness-[0-9a-f-]+\.scope/g)||[]));};
 const before=await list(),controller=new AbortController();let observed;
 const pending=runIsolatedDetonation({html:'<script>while(true){}</script>',durationMs:120000,signal:controller.signal}).then(()=>null,e=>e);
 try{for(let i=0;i<80&&!observed;i++){const scopes=await list();observed=[...scopes].find(name=>!before.has(name));if(!observed)await new Promise(r=>setTimeout(r,100));}assert.ok(observed,'未观察到本次独立 scope');const props=await exec('wsl.exe',['-d','kali-linux','-u','root','--exec','/usr/bin/systemctl','show',observed,'--property=MemoryMax','--property=MemorySwapMax','--property=TasksMax'],{timeout:5000,windowsHide:true});assert.match(props.stdout,/MemoryMax=2147483648/);assert.match(props.stdout,/MemorySwapMax=0/);assert.match(props.stdout,/TasksMax=256/);}
 finally{controller.abort();}
 const result=await pending;assert.match(result?.message||'',/取消/);
 let remaining=true;for(let i=0;i<40&&remaining;i++){remaining=(await list()).has(observed);if(remaining)await new Promise(r=>setTimeout(r,100));}assert.equal(remaining,false,'取消后 scope 必须终止');
});
