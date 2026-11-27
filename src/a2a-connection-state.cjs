'use strict';

const {randomUUID}=require('node:crypto');
const {createTransport}=require('./a2a-transport.cjs');

// Lives in the privileged main process. Callers must persist configuration,
// protect credentials and authorize session binding before invoking this API.
function createConnectionRegistry({transportFactory=createTransport}={}) {
 const configs=new Map(),bindings=new Map(),issued=new WeakMap();
 function configure({id,url,bearer=''}) {
  if(typeof id!=='string'||!id||id.length>128)throw Error('A2A 连接标识无效');
  const transport=transportFactory({url,bearer});
  if(!transport||typeof transport.stream!=='function')throw Error('A2A 传输不可用');
  const revision=randomUUID();configs.set(id,{revision,transport});return {id,revision};
 }
 function bind(sessionId,connectionId) {
  if(typeof sessionId!=='string'||!sessionId||sessionId.length>256)throw Error('A2A 会话标识无效');
  const config=configs.get(connectionId);if(!config)throw Error('A2A 连接不存在');
  const ref=Object.freeze({sessionId,connectionId,revision:config.revision});
  bindings.set(sessionId,ref);issued.set(ref,config);return ref;
 }
 function resolve(ref) {
  const config=issued.get(ref);
  if(!config||bindings.get(ref.sessionId)!==ref||configs.get(ref.connectionId)!==config)throw Error('A2A 会话绑定已失效');
  return config.transport;
 }
 return {configure,bind,resolve,unbind(sessionId){bindings.delete(sessionId);}};
}
module.exports={createConnectionRegistry};
