'use strict';
const {spawn,execFile}=require('node:child_process');
const path=require('node:path');const {randomUUID}=require('node:crypto');const {promisify}=require('node:util');
const runFile=promisify(execFile);
function harnessEnvironment(env=process.env){
 const distro=env.LOCAL_CODEX_KALI_DISTRO||'kali-linux',user=env.LOCAL_CODEX_KALI_USER,group=env.LOCAL_CODEX_KALI_GROUP||user;
 if(!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,63}$/.test(distro))throw Error('Kali WSL 发行版名称无效');
 if(!/^[a-z_][a-z0-9_-]{0,31}$/.test(user||'')||user==='root'||!/^[a-z_][a-z0-9_-]{0,31}$/.test(group||'')||group==='root')throw Error('请设置非 root 的 LOCAL_CODEX_KALI_USER 和 LOCAL_CODEX_KALI_GROUP');
 if(env.LOCAL_CODEX_KALI_CHROMIUM)throw Error('隔离采集仅支持 Kali 的系统 Chromium，请移除 LOCAL_CODEX_KALI_CHROMIUM');
 return {distro,user,group};
}
async function resolveIdentity({distro,user,group,run=runFile}) {
 const options={timeout:15000,encoding:'utf8',windowsHide:true,maxBuffer:4096};
 try {
  const uidText=(await run('wsl.exe',['-d',distro,'-u','root','--exec','/usr/bin/id','-u','--',user],options)).stdout.trim();
  const record=(await run('wsl.exe',['-d',distro,'-u','root','--exec','/usr/bin/getent','group',group],options)).stdout.trim();
  const fields=record.split(':');
  if(!/^[0-9]{1,10}$/.test(uidText)||fields.length!==4||fields[0]!==group||!/^[0-9]{1,10}$/.test(fields[2]))throw Error();
  const uid=Number(uidText),gid=Number(fields[2]);
  if(!Number.isSafeInteger(uid)||!Number.isSafeInteger(gid)||uid<1||gid<1||uid>4294967294||gid>4294967294)throw Error();
  return {uid,gid};
 } catch {throw Error('无法验证 Kali 执行用户和组的非零 UID/GID');}
}
function createBoundedBuffer(limit){let size=0;const chunks=[];return {push(chunk){if(!Buffer.isBuffer(chunk))throw Error('无效采集输出');size+=chunk.length;if(size>limit)throw Error('隔离采集输出过大');chunks.push(chunk);},text(){return Buffer.concat(chunks,size).toString('utf8');}};}
async function runIsolatedDetonation(options={}, {platform=process.platform,env=process.env,run=runFile,spawnProcess=spawn}={}){
 if(platform!=='win32')throw Error('该隔离执行器需要 Windows 上的 Kali WSL');
 const {signal,...input}=options;if(signal?.aborted)throw Error('分析已取消');
 const {distro,user,group}=harnessEnvironment(env);
 const {uid,gid}=await resolveIdentity({distro,user,group,run});
 let stdout;try{({stdout}=await run('wsl.exe',['-d',distro,'-u',user,'--exec','wslpath','-a',path.resolve(__dirname,'..')],{timeout:15000,encoding:'utf8',windowsHide:true}));}catch{throw Error('无法访问指定的 Kali WSL 发行版或用户，请检查环境配置');}
 if(signal?.aborted)throw Error('分析已取消');const root=stdout.trim();if(!root.startsWith('/')||/[\r\n\0]/.test(root))throw Error('无法解析 WSL 项目路径');
 const scopeName=`local-codex-harness-${randomUUID()}.scope`;
 const args=['-d',distro,'-u','root','--exec','/usr/bin/systemd-run','--quiet','--scope','--unit',scopeName,'--property=MemoryMax=2048M','--property=MemorySwapMax=0','--property=TasksMax=256','--property=OOMPolicy=kill','--property=RuntimeMaxSec=55','--','/usr/bin/setpriv',`--reuid=${uid}`,`--regid=${gid}`,'--clear-groups','--no-new-privs','--','/usr/bin/timeout','-k','3','50','/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--ro-bind','/usr','/usr','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--symlink','usr/bin','/bin','--proc','/proc','--dev','/dev','--size','268435456','--tmpfs','/tmp','--dir','/app','--dir','/app/node_modules','--ro-bind',root+'/src/detonation-harness.cjs','/app/detonation-harness.cjs','--ro-bind',root+'/src/isolated-harness-entry.cjs','/app/isolated-harness-entry.cjs','--ro-bind',root+'/node_modules/playwright-core','/app/node_modules/playwright-core','--remount-ro','/dev','--remount-ro','/','--clearenv','--setenv','HOME','/tmp','--setenv','TMPDIR','/tmp','/usr/bin/node','/app/isolated-harness-entry.cjs'];
 const payload=JSON.stringify(input);if(Buffer.byteLength(payload)>2*1024*1024)throw Error('样本参数过大');
 return await new Promise((resolve,reject)=>{let err='',settled=false;const output=createBoundedBuffer(12*1024*1024);const child=spawnProcess('wsl.exe',args,{windowsHide:true,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>finish(Error('隔离采集超时')),65000);const onAbort=()=>finish(Error('分析已取消'));signal?.addEventListener('abort',onAbort,{once:true});
 function finish(error,value){if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);if(error){child.kill();void run('wsl.exe',['-d',distro,'-u','root','--exec','/usr/bin/systemctl','stop',scopeName],{timeout:5000,windowsHide:true}).then(()=>reject(error),()=>reject(new Error(`${error.message}；无法确认隔离进程是否已结束，系统会在 55 秒上限时尝试终止`)));}else resolve(value);}
 child.on('error',()=>finish(Error('无法启动 Kali WSL 隔离环境')));child.stdin.on('error',()=>{});child.stdout.on('data',chunk=>{try{output.push(chunk);}catch(error){finish(error);}});child.stderr.on('data',chunk=>{err=(err+chunk.toString('utf8')).slice(-4096);});child.on('close',code=>{if(code!==0){return finish(Error('隔离采集失败或被资源限制终止；请检查 Kali WSL 的 systemd、cgroup、bubblewrap、指定用户及 Chromium 安装'));}try{const result=JSON.parse(output.text());result.isolation='Kali WSL bubblewrap 用户、网络、PID 与挂载命名空间；无外网接口。WSL 共享内核，不是独立虚拟机；本次进程组内存上限 2048 MiB、无交换空间、最多 256 个任务，/tmp 容量上限 256 MiB，且所有 tmpfs 页计入内存限制；当前仍允许 Chromium 创建用户命名空间，不能保证恶意原生代码无法另建临时文件系统。未知高风险样本仍须独立断网虚拟机。页面探针可被伪造或绕过，时间为近似值。URL 和存储值可能含敏感信息';finish(null,result);}catch{finish(Error('隔离采集返回无效数据'));}});child.stdin.end(payload);
 });
}
module.exports={runIsolatedDetonation,createBoundedBuffer,harnessEnvironment,resolveIdentity};
