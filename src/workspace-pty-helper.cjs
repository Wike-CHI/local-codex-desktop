'use strict';
const {spawn} = require('node-pty');
let terminal, done = false, started = false, queuedBytes = 0, overflow = false, pendingExit = null, drainTimer = null;
function finish(event, code) {
 if (done) return; done = true;
 if (drainTimer) clearTimeout(drainTimer);
 const timer = setTimeout(() => process.exit(code), 2000); timer.unref();
 if (process.connected) process.send(event, () => process.exit(code)); else process.exit(code);
}
function emit(event) {
 if (done || !process.connected) return;
 const bytes = event.type === 'data' ? Buffer.byteLength(event.data,'utf8') : 0;
 if (queuedBytes + bytes > 4 * 1024 * 1024) {
  if (!overflow) { overflow = true; emit({type:'error',message:'终端输出缓冲已满'}); try { terminal?.kill(); } catch {} }
  return;
 }
 queuedBytes += bytes;
 process.send(event, error => { queuedBytes -= bytes; if (error) { try { terminal?.kill(); } catch {} process.exit(1); } else if (pendingExit && queuedBytes === 0) finish(pendingExit,0); });
}
process.on('message', msg => {
 if (!msg || typeof msg !== 'object') return;
 if (msg.type === 'start' && !started) {
  started = true;
  try {
   const shellEnv={...process.env};delete shellEnv.ELECTRON_RUN_AS_NODE;
   terminal = spawn(msg.exe, ['-NoLogo','-NoProfile'], {name:'xterm-256color', cols:msg.cols, rows:msg.rows, cwd:msg.cwd, env:shellEnv, useConptyDll:true});
   terminal.onData(data => emit({type:'data',data}));
   terminal.onExit(({exitCode,signal}={}) => {
    pendingExit={type:'exit',exitCode,signal};
    if(queuedBytes===0)finish(pendingExit,0);
    else drainTimer=setTimeout(()=>finish({type:'error',message:'终端输出未完整传递'},1),2000);
   });
   emit({type:'started'});
  } catch { finish({type:'error',message:'无法启动交互式 PowerShell'},1); }
  return;
 }
 if (!terminal || done) return;
 try {
  if (msg.type === 'write' && typeof msg.data === 'string' && Buffer.byteLength(msg.data,'utf8') <= 65536) terminal.write(msg.data);
  else if (msg.type === 'resize' && Number.isInteger(msg.cols) && msg.cols >= 2 && msg.cols <= 500 && Number.isInteger(msg.rows) && msg.rows >= 2 && msg.rows <= 300) terminal.resize(msg.cols,msg.rows);
  else if (msg.type === 'stop') terminal.kill();
 } catch { emit({type:'error',message:'终端操作失败'}); }
});
process.on('disconnect',()=>{try { terminal?.kill(); } catch {} setTimeout(()=>process.exit(1),1000).unref();});
