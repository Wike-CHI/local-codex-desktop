'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const setup=path.resolve(__dirname,'../setup.ps1');
const system=process.env.SystemRoot||process.env.SYSTEMROOT;
const powershell=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
const program=String.raw`
$ErrorActionPreference='Stop'
$ast=[System.Management.Automation.Language.Parser]::ParseFile($env:TEST_SETUP_PATH,[ref]$null,[ref]$null)
foreach($name in @('Install-ElectronRuntime','Enter-SetupLock','Assert-FreshInstall','Test-SupportedNode')) {
  $fn=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  if(!$fn){throw "missing function $name"}
  . ([scriptblock]::Create($fn.Extent.Text))
}
if($env:TEST_MODE -eq 'lock') {$lock=Enter-SetupLock $env:TEST_LOCK; $lock.Dispose()}
elseif($env:TEST_MODE -eq 'fresh') {Assert-FreshInstall $env:TEST_MODULES $env:TEST_ELECTRON $env:TEST_VENV $env:TEST_MARKER}
elseif($env:TEST_MODE -eq 'version') {if(-not (Test-SupportedNode $env:TEST_VERSION)){exit 1}}
else {Install-ElectronRuntime $env:TEST_SOURCE $env:TEST_TARGET}
`;
function run(vars){
 const env={SystemRoot:system,WINDIR:system,PATH:path.join(system,'System32'),TEST_SETUP_PATH:setup,...vars};
 return spawnSync(powershell,['-NoProfile','-NonInteractive','-Command',program],{encoding:'utf8',env,windowsHide:true,timeout:30000});
}
test('runtime install detects interrupted copy, changed content and supports verified reentry',()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-setup-test-'));
 try {
  const source=path.join(root,'source'),target=path.join(root,'target');fs.mkdirSync(source);fs.mkdirSync(path.join(source,'locales'));
  fs.writeFileSync(path.join(source,'electron.exe'),'synthetic executable');fs.writeFileSync(path.join(source,'icudtl.dat'),'expected-data');fs.writeFileSync(path.join(source,'locales','test.pak'),'locale');
  const env={TEST_SOURCE:source,TEST_TARGET:target};
  assert.equal(run(env).status,0);assert.equal(run(env).status,0,'valid existing copy must be reusable');
  fs.unlinkSync(path.join(target,'icudtl.dat'));const missing=run(env);assert.notEqual(missing.status,0);assert.match(missing.stderr,/incomplete/i);assert.equal(fs.existsSync(path.join(target,'icudtl.dat')),false,'must not silently replace partial runtime');
  fs.writeFileSync(path.join(target,'icudtl.dat'),'wrong----data');assert.notEqual(run(env).status,0,'same-size changed content must be rejected');
  fs.writeFileSync(path.join(target,'icudtl.dat'),'expected-data');fs.writeFileSync(path.join(target,'extra'),'unexpected');assert.notEqual(run(env).status,0,'unexpected files must be rejected');
  const lock=path.join(root,'setup.lock');const lockResult=run({TEST_MODE:'lock',TEST_LOCK:lock});assert.equal(lockResult.status,0);assert.ok(fs.existsSync(lock));const occupied=run({TEST_MODE:'lock',TEST_LOCK:lock});assert.notEqual(occupied.status,0);assert.match(occupied.stderr,/previous setup left a lock/i);
  const modules=path.join(root,'modules'),electron=path.join(root,'runtime'),venv=path.join(root,'venv'),marker=path.join(root,'marker');
  const fresh={TEST_MODE:'fresh',TEST_MODULES:modules,TEST_ELECTRON:electron,TEST_VENV:venv,TEST_MARKER:marker};
  assert.equal(run(fresh).status,0);
  for(const dir of [modules,electron,venv]){
   fs.mkdirSync(dir);const marker=path.join(dir,'keep');fs.writeFileSync(marker,'unchanged');
   const blocked=run(fresh);assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/fresh checkout/i);assert.equal(fs.readFileSync(marker,'utf8'),'unchanged');fs.unlinkSync(marker);fs.rmdirSync(dir);
  }
  fs.writeFileSync(marker,'old marker');assert.notEqual(run(fresh).status,0);assert.equal(fs.readFileSync(marker,'utf8'),'old marker');
 } finally {
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-setup-test-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
test('setup enforces Node sqlite version boundaries',()=>{
 for(const version of ['v22.13.0','v22.17.0','v23.4.0','v24.0.0'])assert.equal(run({TEST_MODE:'version',TEST_VERSION:version}).status,0,version);
 for(const version of ['v21.9.0','v22.12.9','v23.3.9','v22.13.0-pre','invalid'])assert.notEqual(run({TEST_MODE:'version',TEST_VERSION:version}).status,0,version);
});
