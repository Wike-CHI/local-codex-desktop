'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{spawn,execFile}=require('node:child_process'),{promisify}=require('node:util');
const {runIsolatedDetonation}=require('../src/isolated-harness-runner.cjs');const run=promisify(execFile);
test('隔离执行器阻断 Kali 主网络命名空间的 WebRTC UDP', {skip:process.platform!=='win32',timeout:80000},async()=>{
 const js=`const d=require('dgram').createSocket('udp4');d.on('message',()=>process.stdout.write('PACKET\\n'));d.bind(0,'127.0.0.1',()=>process.stdout.write('PORT '+d.address().port+'\\n'));setTimeout(()=>d.close(),60000);`;
 const trap=spawn('wsl.exe',['-d','kali-linux','-u','wike','--exec','node','-e',js],{windowsHide:true});let output='';trap.stdout.on('data',c=>output+=c.toString());
 try{for(let i=0;i<100&&!/PORT \d+/.test(output);i++)await new Promise(r=>setTimeout(r,100));const m=/PORT (\d+)/.exec(output);assert.ok(m,'UDP trap 未启动');const port=Number(m[1]);
 await run('wsl.exe',['-d','kali-linux','-u','wike','--exec','node','-e',`const d=require('dgram').createSocket('udp4');d.send('control',${port},'127.0.0.1',()=>d.close())`],{timeout:10000});for(let i=0;i<30&&!output.includes('PACKET');i++)await new Promise(r=>setTimeout(r,50));assert.match(output,/PACKET/,'对照组未能到达 UDP trap');const before=output.split('PACKET').length-1;
 const html=`<script>const p=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port}'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o));</script>`;const result=await runIsolatedDetonation({html,durationMs:3000});await new Promise(r=>setTimeout(r,500));assert.equal(output.split('PACKET').length-1,before);assert.match(result.isolation,/网络.*命名空间/);assert.ok(result.events.length);
 }finally{trap.kill();}
});
