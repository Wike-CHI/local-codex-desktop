'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {isBridgedRea,classifyEnabledCommands,selectReaServers}=require('../src/rea-classifier.cjs');

test('only recognized REA launcher shapes enter the dedicated bridge',()=>{
 const root=process.env.SystemRoot||process.env.SYSTEMROOT;
 if(!root)return;
 const wsl=path.join(root,'System32','wsl.exe');
 const kali={name:'rea_kali',enabled:true,command:wsl,args:['-d','kali-linux','-u','testuser','--exec','/home/testuser/node/bin/node','/home/testuser/rea-agents/scripts/rea.mjs','mcp']};
 assert.equal(isBridgedRea(kali.name,kali),true);
 assert.deepEqual(classifyEnabledCommands({mcpServers:[kali]}),['rea_kali']);
 for(const invalid of [
  {...kali,name:'other'}, {...kali,name:'rea'}, {...kali,url:'http://127.0.0.1/mcp'},
  {...kali,command:path.join(root,'Temp','wsl.exe')},
  {...kali,args:[...kali.args.slice(0,3),'root',...kali.args.slice(4)]},
  {...kali,args:[...kali.args.slice(0,6),'/tmp/../rea-agents/scripts/rea.mjs','mcp']},
  {...kali,args:[...kali.args,'extra']},
 ]){assert.equal(isBridgedRea(invalid.name,invalid),false);assert.throws(()=>classifyEnabledCommands({mcpServers:[invalid]}),/stdio/);}
 assert.deepEqual(classifyEnabledCommands({mcpServers:[{...kali,enabled:false}]}),[]);
});

test('authenticated filtering rejects ordinary stdio while legacy selection remains unchanged',()=>{
 const ordinary={command:process.execPath,args:['ordinary.js']};
 assert.deepEqual(selectReaServers({rea:ordinary},false),[]);
 assert.deepEqual(selectReaServers({rea:ordinary},true),[]);
 assert.throws(()=>classifyEnabledCommands({mcpServers:[{name:'rea',enabled:true,...ordinary}]}),/stdio/);
 const root=process.env.SystemRoot||process.env.SYSTEMROOT;if(!root)return;
 const legacy={command:path.join(root,'Temp','wsl.exe'),args:['-d','kali-linux','-u','testuser','--exec','node','script','mcp']};
 assert.equal(selectReaServers({rea_kali:legacy},false).length,1);
 assert.equal(selectReaServers({rea_kali:legacy},true).length,0);
 assert.throws(()=>classifyEnabledCommands({mcpServers:[{name:'rea_kali',enabled:true,...legacy}]}),/stdio/);
});
