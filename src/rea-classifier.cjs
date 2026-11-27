'use strict';
const {validReaLaunch}=require('./rea-bridge.cjs');
const path=require('node:path');

// Classification routes already user-enabled launchers through the REA
// bridge. It does not establish executable identity or OS isolation.
function isBridgedRea(name,server){
 if(typeof name!=='string'||!server||server.url||typeof server.command!=='string'||!Array.isArray(server.args))return false;
 const normalized=name.toLowerCase();
 if(normalized==='rea'&&server.args.length!==2)return false;
 if(normalized==='rea_kali'&&server.args.length!==8)return false;
 if(normalized!=='rea'&&normalized!=='rea_kali')return false;
 return validReaLaunch(server.command,server.args);
}
function classifyEnabledCommands(config){
 const result=[];
 for(const server of config?.mcpServers||[]){
  if(!server.enabled||!server.command)continue;
  if(!isBridgedRea(server.name,server))throw Error('认证 HTTP MCP 暂不能与未隔离的 stdio MCP 同时启用');
  result.push(server.name);
 }
 return result;
}
function selectReaServers(servers,hasAuth){return Object.entries(servers).filter(([name,server])=>{if(hasAuth)return isBridgedRea(name,server);const n=name.toLowerCase(),args=server.args||[];return n==='rea'&&server.command&&path.basename(server.command).toLowerCase()==='node.exe'&&args.length===2&&/[\\/]rea-agents[\\/]scripts[\\/]rea\.mjs$/i.test(args[0])&&args[1]==='mcp'||n==='rea_kali'&&server.command&&path.basename(server.command).toLowerCase()==='wsl.exe'&&args.length===8&&args[0]==='-d'&&args[1]==='kali-linux'&&args[2]==='-u'&&typeof args[3]==='string'&&/^[a-z_][a-z0-9_-]{0,31}$/.test(args[3])&&args[3]!=='root'&&args[4]==='--exec'&&args[7]==='mcp';});}
module.exports={isBridgedRea,classifyEnabledCommands,selectReaServers};
