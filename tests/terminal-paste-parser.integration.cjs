'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {_electron:electron}=require('playwright-core'),{Terminal}=require('@xterm/headless');
test('headless and browser xterm agree on paste mode across fragmented controls',{timeout:30000},async()=>{
 const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'paste-parser-'));let app;
 const sys=process.env.SystemRoot||process.env.SYSTEMROOT,system32=path.join(sys,'System32'),env={SystemRoot:sys,WINDIR:sys,COMSPEC:path.join(system32,'cmd.exe'),PATHEXT:'.COM;.EXE;.BAT;.CMD',PATH:[system32,sys].join(';')};
 for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){env[k]=path.join(root,k.toLowerCase());fs.mkdirSync(env[k]);}
 try{
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs'),`--user-data-dir=${path.join(root,'profile')}`],env});
  const page=await app.firstWindow();await page.addScriptTag({path:path.resolve('node_modules/@xterm/xterm/lib/xterm.js')});await page.evaluate(()=>{window.term=new window.Terminal({allowProposedApi:true,scrollback:0});window.term.open(document.getElementById('out'));});
  const head=new Terminal({allowProposedApi:true,scrollback:0});
  try{for(const seq of ['\x1b[?2004h','\x1b]0;test\x07','\x1b[?25;2004l','\x1b[?2004h','\x1bP1;2|test\x1b\\','\x1bc','\x1b[?2004h','\x1b[!p']){
   for(const char of seq){await new Promise(resolve=>head.write(char,resolve));await page.evaluate(c=>new Promise(resolve=>window.term.write(c,resolve)),char);}
   assert.equal(head.modes.bracketedPasteMode,await page.evaluate(()=>window.term.modes.bracketedPasteMode));
  }}finally{head.dispose();}
 }finally{if(app)await app.close();if(path.dirname(root).toLowerCase()===base.toLowerCase()&&/^paste-parser-[A-Za-z0-9]+$/.test(path.basename(root))&&!fs.lstatSync(root).isSymbolicLink())fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
