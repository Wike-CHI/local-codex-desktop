'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs'),os = require('node:os'),{spawnSync}=require('node:child_process');
const { maxPythonPath, electronPath } = require('../src/runtime-paths.cjs');

test('each checkout uses a separate runtime without touching the legacy installation', () => {
  const first = maxPythonPath('C:\\Projects\\One', 'C:\\Users\\Example\\AppData\\Local');
  const same = maxPythonPath('c:\\projects\\one', 'C:\\Users\\Example\\AppData\\Local');
  const second = maxPythonPath('C:\\Projects\\Two', 'C:\\Users\\Example\\AppData\\Local');
  assert.equal(first, same);
  assert.notEqual(first, second);
  assert.ok(first.includes('LocalCodexDesktopOpenSource'));
  assert.ok(!first.includes('LocalCodexDesktopRuntime'));
  assert.equal(path.basename(electronPath('C:\\Projects\\One', 'C:\\Users\\Example\\AppData\\Local')), 'electron.exe');
  assert.throws(() => maxPythonPath('C:\\Projects\\One', ''), /LOCALAPPDATA/);
});
test('a Windows junction and its Unicode target choose the same checkout runtime', {skip:process.platform!=='win32'},()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'open-runtime-path-')),target=path.join(root,'İ 空 target'),link=path.join(root,'junction');
 fs.mkdirSync(target);fs.mkdirSync(path.join(target,'src'));fs.copyFileSync(path.join(__dirname,'../src/runtime-paths.cjs'),path.join(target,'src','runtime-paths.cjs'));
 try{
  fs.symlinkSync(target,link,'junction');
  const system=process.env.SystemRoot||process.env.SYSTEMROOT,env={SystemRoot:system,WINDIR:system,LOCALAPPDATA:path.join(root,'local'),PATH:path.join(system,'System32')};
  const script="const p=require('./src/runtime-paths.cjs');process.stdout.write(JSON.stringify([process.cwd(),p.checkoutRoot(),p.runtimeRoot(),p.maxPythonPath(),p.electronPath()]));";
  const run=cwd=>{const r=spawnSync(process.execPath,['-e',script],{cwd,env,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
  const actual=run(target),viaLink=run(link);assert.equal(viaLink[1],actual[1]);assert.deepEqual(viaLink.slice(2),actual.slice(2));
 }finally{
  if(fs.existsSync(link))fs.unlinkSync(link);
  if(path.dirname(path.resolve(root)).toLowerCase()!==base.toLowerCase()||!/^open-runtime-path-[A-Za-z0-9]+$/.test(path.basename(root))||fs.lstatSync(root).isSymbolicLink())throw Error('refusing to remove non-test directory');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
