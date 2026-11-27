'use strict';
const readline=require('node:readline');const {tools}=require('./browser-mcp.cjs');
let gateway;try{gateway=new URL(process.env.LOCAL_BROWSER_BRIDGE_URL||'');if(gateway.protocol!=='http:'||gateway.hostname!=='127.0.0.1'||gateway.username||gateway.password||gateway.search||gateway.hash||!/^\/[a-f0-9]{64}\/invoke$/.test(gateway.pathname))throw new Error();}catch{process.stderr.write('Invalid browser bridge configuration\n');process.exit(1);}
const respond=(id,body)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...body})+'\n');const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});let queue=Promise.resolve();
rl.on('line',line=>{queue=queue.then(async()=>{let msg;try{if(line.length>150000)throw new Error();msg=JSON.parse(line);}catch{return;}if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||msg.id===undefined)return;
 try{
  if(msg.method==='initialize')return respond(msg.id,{result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'local-browser',version:'1.0.0'}}});
  if(msg.method==='ping')return respond(msg.id,{result:{}});
  if(msg.method==='tools/list')return respond(msg.id,{result:{tools}});
  if(msg.method!=='tools/call')return respond(msg.id,{error:{code:-32601,message:'Method not found'}});
  if(!tools.some(t=>t.name===msg.params?.name))throw new Error('未知浏览器工具');
  const args=msg.params?.arguments??{};if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('浏览器工具参数无效');
  const response=await fetch(gateway,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({name:msg.params.name,arguments:args}),signal:AbortSignal.timeout(35000)});let data;try{data=await response.json();}catch{throw new Error('浏览器桥响应无效');}
  if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'浏览器操作失败');const result=data.result;if(!result||typeof result!=='object')throw new Error('浏览器返回了无效结果');
  const content=result.image?[{type:'image',data:result.image,mimeType:result.mimeType}]:[{type:'text',text:JSON.stringify(result)}];return respond(msg.id,{result:{content}});
 }catch(error){const text=String(error.message||'浏览器桥不可用').replaceAll(gateway.href,'[隐藏地址]').replaceAll(gateway.pathname.split('/')[1],'[隐藏]');return respond(msg.id,{result:{isError:true,content:[{type:'text',text:text.slice(0,400)}]}});}
 }).catch(()=>{});});rl.on('close',()=>process.exit(0));
