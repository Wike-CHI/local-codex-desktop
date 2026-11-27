'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
class ModelSecret {
 constructor(file,storage){this.file=file;this.storage=storage;}
 read(){let data;try{data=fs.readFileSync(this.file);}catch(e){if(e.code==='ENOENT')return null;throw new Error('模型密钥无法读取');}try{if(!this.storage.isEncryptionAvailable())throw Error();const value=JSON.parse(this.storage.decryptString(data));if(typeof value.baseUrl!=='string'||typeof value.apiKey!=='string')throw Error();return value;}catch{throw new Error('模型密钥无法解密');}}
 keyFor(baseUrl){const value=this.read();return value?.baseUrl===baseUrl?value.apiKey:'';}
 save(baseUrl,apiKey,clear=false){if(typeof clear!=='boolean'||apiKey!==undefined&&(typeof apiKey!=='string'||apiKey.length>4096||/[\r\n]/.test(apiKey)))throw new Error('模型 API 密钥无效');if(clear){try{fs.unlinkSync(this.file);}catch(e){if(e.code!=='ENOENT')throw e;}return;}if(!apiKey?.trim())return;if(!this.storage.isEncryptionAvailable())throw new Error('系统安全存储不可用，未保存模型密钥');const encrypted=this.storage.encryptString(JSON.stringify({baseUrl,apiKey:apiKey.trim()}));fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=`${this.file}.${crypto.randomUUID()}.tmp`;try{fs.writeFileSync(tmp,encrypted,{mode:0o600});fs.renameSync(tmp,this.file);}finally{try{fs.unlinkSync(tmp);}catch{}}}
}
module.exports={ModelSecret};
