'use strict';
function validateEndpoint(baseUrl,mode='local'){
 if(!['local','cloud'].includes(mode))throw new Error('模型服务类型无效');
 let url;try{url=new URL(baseUrl);}catch{throw new Error('模型服务地址无效');}
 if(url.username||url.password||url.search||url.hash)throw new Error('服务地址不能包含账号、密码、查询参数或片段');
 const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
 if(mode==='local'&&(!local||!['http:','https:'].includes(url.protocol)))throw new Error('本地模式仅支持本机 HTTP(S) 地址');
 if(mode==='cloud'&&(url.protocol!=='https:'||local))throw new Error('云端模式需要非本机 HTTPS 地址');
 return url.toString().replace(/\/+$/,'');
}
module.exports={validateEndpoint};
