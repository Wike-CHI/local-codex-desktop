'use strict';
const http=require('node:http');const crypto=require('node:crypto');const fs=require('node:fs');const path=require('node:path');
const {delegate,ENDPOINTS,MAX_INPUT_BYTES}=require('./cloud-delegation.cjs');
const PROVIDERS=Object.keys(ENDPOINTS);
const TASKS=Object.freeze({review:'请对以下工作区代码进行审查，指出具体缺陷和改进建议。',explain:'请解释以下工作区代码的职责和数据流。',debug:'请分析以下工作区代码可能的错误和排查方法。',test:'请为以下工作区代码提出有意义的测试建议。',change:'请为以下工作区代码提出具体修改建议。'});
const EXTENSIONS=new Set(['.js','.cjs','.mjs','.ts','.tsx','.jsx','.py','.go','.rs','.c','.cpp','.h','.hpp','.java','.kt','.swift','.cs','.dart','.html','.css','.scss','.vue','.svelte','.md','.json','.yaml','.yml','.toml','.sql','.sh','.ps1','.txt','.xml','.gradle','.properties']);
const BLOCKED_DIRS=new Set(['.git','.svn','.hg','.ssh','.aws','.azure','.codex','.config','node_modules']);
const forbiddenName=name=>/^\.env(?:\.|$)/i.test(name)||/^\.(?:npmrc|pypirc|netrc|git-credentials)$/i.test(name)||/(?:secret|credential|password|token|private[_-]?key)/i.test(name)||/\.(?:pem|key|p12|pfx|jks|kdbx?)$/i.test(name);
const sensitive=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b|(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*['"][^'"\r\n]{12,}['"]|\bauthorization\b['"]?\s*[:=]\s*['"]?\s*bearer\s+[A-Za-z0-9._~+\/-]{8,}|\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|amqp):\/\/[^\s\/@:]+:[^\s\/@]+@/i;
function safeTaskContext(value){if(typeof value!=='string')return '';const t=value.trim();if(!t||t.length>1000||/```|[\r\n]/.test(t)||sensitive.test(t))return '';return t;}
function buildTask(workspace,taskKind,files,taskContext=''){
 if(!Object.hasOwn(TASKS,taskKind))throw new Error('任务类型无效');
 if(!Array.isArray(files)||files.length<1||files.length>8||new Set(files).size!==files.length)throw new Error('请选择 1 至 8 个不同的工作区文件');
 const root=fs.realpathSync.native(workspace);if(!fs.statSync(root).isDirectory())throw new Error('工作区不可用');
 let total=0;const sections=[];
 for(const name of files){
  if(typeof name!=='string'||!name||name.length>512||/[\x00-\x1f:]/.test(name)||path.isAbsolute(name)||path.win32.isAbsolute(name))throw new Error('文件路径无效');
  const parts=name.split(/[\\/]/);if(parts.some(x=>!x||x==='.'||x==='..'||BLOCKED_DIRS.has(x.toLowerCase())||forbiddenName(x)))throw new Error('文件路径不允许');
  if(!EXTENSIONS.has(path.extname(parts.at(-1)).toLowerCase()))throw new Error('仅支持代码和文本文件');
  let current=root;for(const part of parts){current=path.join(current,part);const stat=fs.lstatSync(current);if(stat.isSymbolicLink())throw new Error('不允许通过符号链接选择文件');}
  const real=fs.realpathSync.native(current),relative=path.relative(root,real);if(!relative||relative==='..'||relative.startsWith(`..${path.sep}`)||path.isAbsolute(relative))throw new Error('文件不在工作区内');
  const canonicalParts=relative.split(/[\\/]/);if(canonicalParts.some(x=>!x||BLOCKED_DIRS.has(x.toLowerCase())||forbiddenName(x))||!EXTENSIONS.has(path.extname(canonicalParts.at(-1)).toLowerCase()))throw new Error('文件路径不允许');
  const st=fs.statSync(real);if(!st.isFile()||st.nlink>1||st.size>32768)throw new Error('文件不可用、存在硬链接或超过 32 KB');total+=st.size;if(total>98304)throw new Error('所选文件合计超过 96 KB');
  let buf;const fd=fs.openSync(real,'r');try{const opened=fs.fstatSync(fd);if(!opened.isFile()||opened.nlink>1||opened.size!==st.size||opened.ino!==st.ino||opened.dev!==st.dev||fs.realpathSync.native(current)!==real)throw new Error('文件路径已变化');buf=fs.readFileSync(fd);}finally{fs.closeSync(fd);}if(buf.length!==st.size||buf.includes(0))throw new Error('文件已变化或不是文本');let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(buf);}catch{throw new Error('文件不是有效 UTF-8 文本');}
  if(sensitive.test(content))throw new Error('文件可能包含凭据，不能自动发送');
  sections.push(`文件: ${parts.join('/')}\n\`\`\`\n${content}\n\`\`\``);
 }
 const context=safeTaskContext(taskContext);const text=`${TASKS[taskKind]}${context?'\n用户本轮任务：'+context:''}\n\n${sections.join('\n\n')}`;if(Buffer.byteLength(text,'utf8')>MAX_INPUT_BYTES)throw new Error('任务内容过大');return text;
}
function cleanProviders(input){if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('云端团队配置无效');const out=Object.create(null);for(const [provider,cfg] of Object.entries(input)){if(!PROVIDERS.includes(provider)||!cfg||typeof cfg!=='object'||Array.isArray(cfg))throw new Error('云端服务商配置无效');if(cfg.enabled===false)continue;if(cfg.enabled!==true||!['cn','global'].includes(cfg.region)||typeof cfg.model!=='string'||!cfg.model.trim()||cfg.model.length>128||/[\r\n]/.test(cfg.model)||typeof cfg.apiKey!=='string'||!cfg.apiKey.trim()||cfg.apiKey.length>4096||/[\r\n]/.test(cfg.apiKey))throw new Error('云端模型或密钥配置无效');out[provider]=Object.freeze({provider,region:cfg.region,model:cfg.model.trim(),apiKey:cfg.apiKey});}if(!Object.keys(out).length)throw new Error('没有启用的云端子代理');return out;}
async function startCloudTeamBridge({providers,workspace,taskContext='',maxConcurrent=2,delegateImpl=delegate,onEvent=()=>{},beforeTool}={}){
 const selected=cleanProviders(providers);if(typeof workspace!=='string'||!path.isAbsolute(workspace))throw new Error('必须指定工作区绝对路径');const root=fs.realpathSync.native(workspace);if(!fs.statSync(root).isDirectory())throw new Error('工作区不可用');
 if(!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>4||typeof delegateImpl!=='function'||typeof onEvent!=='function'||beforeTool!==undefined&&typeof beforeTool!=='function')throw new Error('云端团队配置无效');
 const token=crypto.randomBytes(32).toString('hex'),sockets=new Set(),running=new Set();let closed=false;function emit(e){try{onEvent(e);}catch{}}
 const server=http.createServer(async(req,res)=>{res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');const reply=(status,value)=>{if(res.destroyed||res.writableEnded)return;if(!res.headersSent)res.writeHead(status);res.end(JSON.stringify(value));};if(closed||req.method!=='POST'||req.url!==`/${token}/invoke`)return reply(404,{error:'未找到云端任务'});let size=0;const chunks=[];try{for await(const chunk of req){size+=chunk.length;if(size>8192)return reply(413,{error:'任务参数过大'});chunks.push(chunk);}}catch{return reply(400,{error:'无效请求'});}let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reply(400,{error:'无效请求'});}
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(x=>!['provider','taskKind','files'].includes(x))||typeof body.provider!=='string'||!Object.hasOwn(selected,body.provider)||typeof body.taskKind!=='string'||!Array.isArray(body.files))return reply(400,{error:'子代理未启用或任务参数无效'});
 try{if(beforeTool)await beforeTool('cloud_team.ask_cloud_agent');}catch(error){return reply(403,{error:`MAX 前置检查拒绝：${String(error?.message||'检查失败').slice(0,200)}`});}if(closed||res.destroyed)return;
 if(running.size>=maxConcurrent)return reply(429,{error:'云端子代理并发已满，请稍后重试'});let text;try{text=buildTask(root,body.taskKind,body.files,taskContext);}catch{return reply(400,{error:'文件或任务不符合工作区安全限制'});}
 const controller=new AbortController();running.add(controller);const config=selected[body.provider];emit({type:'start',provider:body.provider,taskKind:body.taskKind,files:[...body.files]});const timer=setTimeout(()=>controller.abort(),125000);timer.unref();
 try{const result=await delegateImpl({...config,text,signal:controller.signal,timeoutMs:120000});if(controller.signal.aborted||closed)return;if(typeof result?.text!=='string'||!result.text.trim())throw new Error('empty');let output=result.text.slice(0,200000);for(const value of Object.values(selected))output=output.split(value.apiKey).join('[密钥已隐藏]');emit({type:'completed',provider:body.provider});reply(200,{text:output,finishReason:result.finishReason||null});}catch{if(!closed){emit({type:'failed',provider:body.provider});reply(502,{error:'云端子代理调用失败或超时'});}}finally{clearTimeout(timer);running.delete(controller);}});
 server.headersTimeout=10000;server.requestTimeout=15000;server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return {url:`http://127.0.0.1:${server.address().port}/${token}/invoke`,providers:Object.keys(selected),close:async()=>{if(closed)return;closed=true;for(const c of running)c.abort();for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));}};
}
module.exports={startCloudTeamBridge,cleanProviders,buildTask,safeTaskContext,TASKS};
