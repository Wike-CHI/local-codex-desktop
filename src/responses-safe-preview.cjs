'use strict';

// Transient UI-only preview; raw SSE still waits for the independent complete
// response audit before it is sent to Codex. This is not a secret detector for
// encodings or unrelated metadata fields.
function createSafePreview({secrets,emit}) {
 const known=secrets.filter(s=>typeof s==='string'&&s).map(secret=>{const prefix=new Uint32Array(secret.length);for(let i=1,j=0;i<secret.length;i++){while(j&&secret[i]!==secret[j])j=prefix[j-1];if(secret[i]===secret[j])j++;prefix[i]=j;}return {secret,prefix};}),messages=new Set();
 const decoder=new TextDecoder('utf-8',{fatal:true});let lineParts=[],lineLength=0,data=[],frameLength=0,eventName=null,afterCR=false,closed=false,pending='',visible='',timer=null,dirty=false,total=0,events=0,lines=0;const ended=new Set();
 function close(){if(closed)return;closed=true;if(timer)clearTimeout(timer);timer=null;dirty=false;pending='';visible='';try{emit('');}catch{}}
 function flush(){timer=null;if(closed||!dirty)return;dirty=false;try{emit(visible);}catch{close();}}
 function publish(delta){
  const combined=pending+delta;
  let hold=0;for(const {secret,prefix} of known){let matched=0;for(let i=0;i<combined.length;i++){while(matched&&combined[i]!==secret[matched])matched=prefix[matched-1];if(combined[i]===secret[matched])matched++;if(matched===secret.length){close();return;}}hold=Math.max(hold,matched);}
  const prefix=combined.slice(0,combined.length-hold);pending=combined.slice(combined.length-hold);
  if(prefix){const first=!visible;visible=(visible+prefix).slice(-100000);dirty=true;if(first)flush();else if(!timer){timer=setTimeout(flush,60);timer.unref?.();}}
 }
 function frame(){
  if(!data.length){eventName=null;return;}const raw=data.join('\n'),name=eventName;data=[];eventName=null;if(raw==='[DONE]')return close();
  let event;try{event=JSON.parse(raw);}catch{return close();}
  if(++events>16384||!event||typeof event!=='object'||Array.isArray(event)||typeof event.type!=='string'||(name!==null&&name!==event.type)||event.type==='error'||event.type==='response.failed'||event.status==='failed'||event.response?.status==='failed'||event.error!=null||event.response?.error!=null)return close();
  if(event.type==='response.completed'||event.type==='response.incomplete')return close();
  if(event.type==='response.output_item.added'&&event.item?.type==='message'&&event.item.role==='assistant'&&typeof event.item.id==='string'){if(messages.has(event.item.id))return close();messages.add(event.item.id);}
  else if(event.type==='response.output_item.done'&&typeof event.item?.id==='string'&&messages.has(event.item.id))ended.add(event.item.id);
  else if(event.type==='response.output_text.delta'){
   if(typeof event.item_id!=='string'||!messages.has(event.item_id)||ended.has(event.item_id)||typeof event.delta!=='string')return close();
   publish(event.delta);
  }
 }
 function line(value){frameLength+=value.length+1;if(frameLength>2*1024*1024||++lines>8192)return close();if(!value){frame();frameLength=0;lines=0;return;}if(value==='event'||value.startsWith('event:')){if(eventName!==null)return close();eventName=value==='event'?'':value.slice(6).replace(/^ /,'');if(!eventName||eventName==='error'||eventName==='response.failed')return close();}else if(value==='data'||value.startsWith('data:'))data.push(value==='data'?'':value.slice(5).replace(/^ /,''));}
 function feedText(text){let start=0;for(let i=0;i<text.length&&!closed;i++){
  if(afterCR){afterCR=false;if(text[i]==='\n'){start=i+1;continue;}}
  if(text[i]!=='\r'&&text[i]!=='\n')continue;
  const part=text.slice(start,i);lineLength+=part.length;if(lineLength>2*1024*1024){close();return;}lineParts.push(part);const complete=lineParts.join('');lineParts=[];lineLength=0;line(complete);afterCR=text[i]==='\r';start=i+1;
 }if(!closed&&start<text.length){const part=text.slice(start);lineLength+=part.length;if(lineLength>2*1024*1024||lineParts.length>=8192)return close();lineParts.push(part);}}
 return {write(chunk){if(closed)return;try{total+=chunk.byteLength;if(total>16*1024*1024)return close();feedText(decoder.decode(chunk,{stream:true}));}catch{close();}},finish(){if(closed)return;try{feedText(decoder.decode());}catch{}finally{close();}},close};
}
module.exports={createSafePreview};
