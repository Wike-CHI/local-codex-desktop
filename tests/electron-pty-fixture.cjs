'use strict';
const {app}=require('electron');
const {createWorkspacePty}=require('../src/workspace-pty.cjs');
app.whenReady().then(()=>{
 const service=createWorkspacePty(),owner={windowId:1,sessionId:'electron-proof'};
 let terminalId='',received='';
 const timer=setTimeout(()=>{service.close();console.error('TIMEOUT');app.exit(1);},12000);
 const {id}=service.start({owner,cwd:process.cwd(),cols:80,rows:24,emit:event=>{
  if(event.type==='started')service.write({owner,id:terminalId,data:"Write-Output ('ELECTRON_'+'PTY_OK'); exit\r"});
  if(event.type==='data')received+=event.data;
  if(event.type==='error')console.error('PTY_ERROR');
  if(event.type==='exit'){clearTimeout(timer);service.close();if(received.includes('ELECTRON_PTY_OK')&&event.exitCode===0){console.log('ELECTRON_PTY_OK');app.exit(0);}else{console.error('MISSING_OUTPUT');app.exit(1);}}
 }});terminalId=id;
});
