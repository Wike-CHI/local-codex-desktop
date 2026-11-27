'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {runtimeRoot}=require('../src/runtime-paths.cjs'),marker=require('../src/install-marker.cjs');
const project=path.resolve(__dirname,'..');
test('MAX launcher requires installation marker and respects a held setup lock',()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-max-lock-')),checkout=path.join(root,'checkout'),local=path.join(root,'local'),old=process.env.LOCALAPPDATA;
 fs.mkdirSync(checkout);fs.mkdirSync(local);fs.mkdirSync(path.join(checkout,'src'));fs.mkdirSync(path.join(checkout,'node_modules'));
 for(const f of ['launch.cjs','runtime-paths.cjs','install-marker.cjs'])fs.copyFileSync(path.join(project,'src',f),path.join(checkout,'src',f));
 fs.copyFileSync(path.join(project,'package-lock.json'),path.join(checkout,'package-lock.json'));const vendor=path.join(checkout,'vendor','max-agent');fs.mkdirSync(vendor,{recursive:true});fs.copyFileSync(path.join(project,'vendor','max-agent','desktop-requirements.lock'),path.join(vendor,'desktop-requirements.lock'));
 process.env.LOCALAPPDATA=local;
 try{
  const rt=runtimeRoot(checkout,local),electron=path.join(rt,'electron-45.4.1'),python=path.join(rt,'max-agent-venv','Scripts');fs.mkdirSync(electron,{recursive:true});fs.mkdirSync(python,{recursive:true});fs.writeFileSync(path.join(electron,'electron.exe'),'fixture');fs.writeFileSync(path.join(electron,'icudtl.dat'),'fixture');fs.writeFileSync(path.join(python,'python.exe'),'fixture');
  const system=process.env.SystemRoot||process.env.SYSTEMROOT,env={SystemRoot:system,WINDIR:system,LOCALAPPDATA:local,PATH:path.join(system,'System32')};
  const run=()=>spawnSync(process.execPath,[path.join(checkout,'src','launch.cjs'),'--max-agent','--help'],{cwd:checkout,env,encoding:'utf8',windowsHide:true,timeout:5000});
  const incomplete=run();assert.notEqual(incomplete.status,0);assert.match(incomplete.stderr,/未安装完整/);
  marker.write(checkout);const lock=path.join(rt,'setup.lock');fs.writeFileSync(lock,'held');
  const blocked=run();assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/setup.lock/);assert.equal(fs.readFileSync(lock,'utf8'),'held');
  fs.unlinkSync(lock);
  const observed=path.join(root,'args.json'),hook=path.join(root,'hook.cjs');fs.writeFileSync(hook,`const cp=require('node:child_process'),fs=require('node:fs'),{EventEmitter}=require('node:events');cp.spawn=(file,args)=>{fs.writeFileSync(${JSON.stringify(observed)},JSON.stringify({file,args}));const child=new EventEmitter();setImmediate(()=>{child.emit('spawn');child.emit('exit',17,null)});return child;};`);
  const args=['--config','空 格 & example','--literal=a=b'];const simulated=spawnSync(process.execPath,['--require',hook,path.join(checkout,'src','launch.cjs'),'--max-agent',...args],{cwd:checkout,env,encoding:'utf8',windowsHide:true,timeout:5000});
  assert.equal(simulated.status,17,'child exit status must propagate');const captured=JSON.parse(fs.readFileSync(observed,'utf8'));assert.deepEqual(captured.args,['-m','max_agent.cli.main',...args]);assert.equal(fs.existsSync(lock),false);
  // Exercise the actual .cmd parsing boundary with harmless quoted characters.
  // cmd expands %VARIABLE% before the batch file; this is not a promise that
  // arbitrary unquoted shell input is safe or preserved.
  fs.copyFileSync(path.join(project,'MAX-Agent.cmd'),path.join(checkout,'MAX-Agent.cmd'));
  const cmdEnv={...env,COMSPEC:path.join(system,'System32','cmd.exe'),APPDATA:path.join(root,'appdata'),NODE_OPTIONS:`--require=${JSON.stringify(hook)}`,PATH:[path.dirname(process.execPath),path.join(system,'System32')].join(';'),MAX_CLI_TEST_MARKER:'expanded'};
  const command='MAX-Agent.cmd "--amp=a&echo UNEXPECTED_CMD" "--pipe=b|echo UNEXPECTED_PIPE" "--caret=c^d" "--percent=e%f" "--quote=hello\\\"world" "--expanded=%MAX_CLI_TEST_MARKER%"';
  const viaCmd=spawnSync(cmdEnv.COMSPEC,['/d','/s','/c',command],{cwd:checkout,env:cmdEnv,encoding:'utf8',windowsHide:true,windowsVerbatimArguments:true,timeout:5000});
  assert.equal(viaCmd.status,17,viaCmd.stderr);assert.doesNotMatch(viaCmd.stdout,/UNEXPECTED_CMD|UNEXPECTED_PIPE/);
  assert.deepEqual(JSON.parse(fs.readFileSync(observed,'utf8')).args,['-m','max_agent.cli.main','--amp=a&echo UNEXPECTED_CMD','--pipe=b|echo UNEXPECTED_PIPE','--caret=c^d','--percent=e%f','--quote=hello"world','--expanded=expanded']);
 }finally{
  if(old===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=old;
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-max-lock-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
test('MAX command help runs with installed runtime without touching user database',{timeout:20000},()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-max-cli-')),appdata=path.join(root,'appdata'),db=path.join(appdata,'Local Codex Open Source','max-agent.sqlite3');fs.mkdirSync(path.dirname(db),{recursive:true});fs.writeFileSync(db,'synthetic-existing-database');
 const system=process.env.SystemRoot||process.env.SYSTEMROOT,system32=path.join(system,'System32'),env={SystemRoot:system,WINDIR:system,APPDATA:appdata,LOCALAPPDATA:process.env.LOCALAPPDATA,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[path.dirname(process.execPath),system32,system].join(';')};
 try{
  const r=spawnSync(env.COMSPEC,['/d','/s','/c','MAX-Agent.cmd --help'],{cwd:project,env,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Usage|用法|MAX/i);assert.equal(fs.readFileSync(db,'utf8'),'synthetic-existing-database');
 }finally{
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-max-cli-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
