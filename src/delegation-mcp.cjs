'use strict';
const readline=require('node:readline');
const raw=process.env.LOCAL_DELEGATION_URL||'';
let gateway;try{gateway=new URL(raw);if(gateway.protocol!=='http:'||gateway.hostname!=='127.0.0.1'||gateway.username||gateway.password||gateway.search||gateway.hash||!/^\/[a-f0-9]{64}\/invoke$/.test(gateway.pathname))throw new Error();}catch{process.stderr.write('Invalid delegation bridge configuration\n');process.exit(1);}
const write=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
const fail=(id,code,message)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\n');
const tool={name:'run_preapproved_cloud_task',description:'执行用户预先明确授权的一次云端子代理任务。任务内容、模型和服务商已由用户固定；不得传入参数。仅在用户要求使用已授权任务时调用。',inputSchema:{type:'object',properties:{},additionalProperties:false}};
const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',async line=>{
  let msg;try{if(line.length>100000)throw new Error();msg=JSON.parse(line);}catch{return;}
  if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')return;
  if(msg.id===undefined)return;
  try {
    if(msg.method==='initialize') return write(msg.id,{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'preapproved-cloud-delegation',version:'1.0.0'}});
    if(msg.method==='ping') return write(msg.id,{});
    if(msg.method==='tools/list') return write(msg.id,{tools:[tool]});
    if(msg.method==='tools/call'){
      const args=msg.params?.arguments??{};
      if(msg.params?.name!==tool.name || !args || typeof args!=='object'||Array.isArray(args)||Object.keys(args).length) return fail(msg.id,-32602,'无效工具或参数');
      const response=await fetch(gateway,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(180000)});
      let value;try{value=await response.json();}catch{value={};}
      if(!response.ok||typeof value.text!=='string')return write(msg.id,{isError:true,content:[{type:'text',text:value.error||'已授权任务执行失败'}]});
      return write(msg.id,{content:[{type:'text',text:value.text+(value.finishReason==='length'?'\n[云端回复达到输出上限，可能未完成]':'')}]});
    }
    return fail(msg.id,-32601,'Method not found');
  }catch{return write(msg.id,{isError:true,content:[{type:'text',text:'子代理不可用或请求失败'}]});}
});
