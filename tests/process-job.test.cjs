'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function childWait(proc){return new Promise((resolve,reject)=>{proc.once('exit',resolve);proc.once('error',reject);});}
test('owner kill ends job descendants while unrelated process survives',{skip:process.platform!=='win32',timeout:35000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-job-test-')),marker=path.join(dir,'should-not-exist'),guard=path.resolve(__dirname,'../src/process-job.cjs');
 const payload=`(async()=>{const protect=require(${JSON.stringify(guard)}).protectProcessTree;const pair=await Promise.all([protect(),protect()]);if(pair[0]!==pair[1])throw Error('not singleton');const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify("setTimeout(()=>require('node:fs').writeFileSync(process.argv[1],'survived'),3000)")},${JSON.stringify(marker)}],{stdio:'ignore',windowsHide:true});process.stdout.write('READY '+c.pid+'\\n');setInterval(()=>{},1000)})().catch(e=>{console.error(e);process.exit(1)})`;
 const owner=spawn(process.execPath,['-e',payload],{stdio:['ignore','pipe','pipe'],windowsHide:true});const sentinel=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});let out='',err='';owner.stdout.on('data',s=>out+=s);owner.stderr.on('data',s=>err+=s);
 try{for(let i=0;i<200&&!out.includes('READY ');i++){if(owner.exitCode!==null)throw Error(err);await sleep(50);}assert.match(out,/READY \d+/);const exited=childWait(owner);owner.kill('SIGKILL');await exited;await sleep(4500);assert.equal(fs.existsSync(marker),false,'descendant survived owner death');assert.equal(sentinel.exitCode,null,'unrelated process was terminated');}finally{if(owner.exitCode===null)owner.kill();if(sentinel.exitCode===null)sentinel.kill();await sleep(200);try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
});

test('watchdog failure terminates only its owner and descendants',{skip:process.platform!=='win32',timeout:35000},async()=>{
 const guard=path.resolve(__dirname,'../src/process-job.cjs');
 const payload=`(async()=>{const j=await require(${JSON.stringify(guard)}).protectProcessTree();process.stdout.write('READY '+j.watchdog.pid+'\\n');setInterval(()=>{},1000)})().catch(e=>{console.error(e);process.exit(1)})`;
 const owner=spawn(process.execPath,['-e',payload],{stdio:['ignore','pipe','pipe'],windowsHide:true}),sentinel=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});let out='',err='';owner.stdout.on('data',s=>out+=s);owner.stderr.on('data',s=>err+=s);
 try{for(let i=0;i<200&&!out.includes('READY ');i++){if(owner.exitCode!==null)throw Error(err);await sleep(50);}const match=/READY (\d+)/.exec(out);assert.ok(match,err);const exited=childWait(owner);process.kill(Number(match[1]),'SIGKILL');await Promise.race([exited,sleep(5000).then(()=>{throw Error('owner survived watchdog death');})]);assert.equal(sentinel.exitCode,null);}finally{if(owner.exitCode===null)owner.kill();if(sentinel.exitCode===null)sentinel.kill();}
});

test('invalid watchdog owner is rejected without touching unrelated process',{skip:process.platform!=='win32',timeout:15000},async()=>{
 const sentinel=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});const exe=path.join(process.env.SystemRoot||process.env.SYSTEMROOT,'System32','WindowsPowerShell','v1.0','powershell.exe');const ps=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',path.resolve(__dirname,'../src/process-job-watchdog.ps1'),'-OwnerPid',String(sentinel.pid),'-Nonce','bad'],{stdio:'ignore',windowsHide:true});
 try{assert.notEqual(await childWait(ps),0);assert.equal(sentinel.exitCode,null);}finally{if(sentinel.exitCode===null)sentinel.kill();}
});

test('normal owner exit also terminates its descendants',{skip:process.platform!=='win32',timeout:20000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-job-normal-')),marker=path.join(dir,'should-not-exist'),guard=path.resolve(__dirname,'../src/process-job.cjs');
 const payload=`(async()=>{await require(${JSON.stringify(guard)}).protectProcessTree();require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify("setTimeout(()=>require('node:fs').writeFileSync(process.argv[1],'survived'),2500)")},${JSON.stringify(marker)}],{stdio:'ignore',windowsHide:true});setTimeout(()=>process.exit(0),100)})().catch(e=>{console.error(e);process.exit(1)})`;
 const owner=spawn(process.execPath,['-e',payload],{stdio:['ignore','pipe','pipe'],windowsHide:true});let err='';owner.stderr.on('data',s=>err+=s);try{const code=await childWait(owner);assert.equal(code,0,err);await sleep(3500);assert.equal(fs.existsSync(marker),false);}finally{if(owner.exitCode===null)owner.kill();try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
});

test('startup timeout fails closed without killing an uncertain watcher or retrying',{skip:process.platform!=='win32',timeout:3000},async()=>{
 const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');let calls=0,kills=0,child,nonce;
 const fake=(_exe,args)=>{calls++;nonce=args[args.indexOf('-Nonce')+1];child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.unref=()=>{};child.kill=()=>{kills++;};return child;};
 const {protectProcessTree}=require('../src/process-job.cjs');const first=protectProcessTree({timeoutMs:20,spawnImpl:fake});await assert.rejects(first,/重启应用/);child.stdout.write(`READY ${nonce}\n`);await sleep(30);const second=protectProcessTree({timeoutMs:20,spawnImpl:fake});assert.strictEqual(first,second);await assert.rejects(second,/重启应用/);assert.equal(calls,1);assert.equal(kills,0);child.stdout.destroy();child.stderr.destroy();
});

test('creation-time mismatch rejects attachment before touching owner',{skip:process.platform!=='win32',timeout:20000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-job-identity-')),source=fs.readFileSync(path.resolve(__dirname,'../src/process-job-watchdog.ps1'),'utf8');const modified=source.replace('$owner.CreationDate.ToFileTimeUtc()', '($owner.CreationDate.ToFileTimeUtc()+10000000)');assert.notEqual(modified,source);const script=path.join(dir,'watchdog.ps1');fs.writeFileSync(script,modified);
 const exe=path.join(process.env.SystemRoot||process.env.SYSTEMROOT,'System32','WindowsPowerShell','v1.0','powershell.exe');const payload=`const {spawn}=require('node:child_process');const p=spawn(${JSON.stringify(exe)},['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',${JSON.stringify(script)},'-OwnerPid',String(process.pid),'-Nonce','x'],{stdio:'ignore',windowsHide:true});p.on('exit',code=>{if(code!==0){process.stdout.write('REJECTED\\n');process.exit(0)}process.exit(1)});`;
 const owner=spawn(process.execPath,['-e',payload],{stdio:['ignore','pipe','pipe'],windowsHide:true});let out='',err='';owner.stdout.on('data',x=>out+=x);owner.stderr.on('data',x=>err+=x);try{assert.equal(await childWait(owner),0,err);assert.match(out,/REJECTED/);}finally{if(owner.exitCode===null)owner.kill();try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
});
