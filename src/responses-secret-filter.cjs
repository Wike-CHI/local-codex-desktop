'use strict';
const {Transform}=require('node:stream');
const failure='event: error\ndata: {"type":"error","message":"模型响应包含受保护的凭据或无法安全检查，已停止处理"}\n\n';
const MAX_BYTES=16*1024*1024,MAX_FRAME=2*1024*1024,MAX_LINES=8192,MAX_EVENTS=16384;

// Nothing reaches the CLI until the bounded, complete response was checked.
// Replacing text could change tool arguments, so unsafe responses fail closed.
function secretResponseFilter(secrets,onEvent){
 const bytes=Buffer.allocUnsafe(MAX_BYTES);let length=0;
 return new Transform({transform(chunk,_encoding,done){try{if(chunk.length>MAX_BYTES-length)throw Error('模型响应超过安全检查上限');chunk.copy(bytes,length);length+=chunk.length;done();}catch(e){done(e);}},flush(done){try{
  let input;try{input=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length));}catch{this.push(failure);done();return;}
  const known=secrets.filter(s=>typeof s==='string'&&s),events=[],deltas=new Map(),snapshots=new Map(),allDeltas=[];let unsafe=false,terminalSeen=false,data=[],frameBytes=0,lines=0;
  const hasSecret=value=>known.some(s=>value.includes(s));
  const visit=value=>{if(typeof value==='string'){if(hasSecret(value))unsafe=true;return;}if(Array.isArray(value)){for(const x of value)visit(x);return;}if(value&&typeof value==='object')for(const [k,v] of Object.entries(value)){if(hasSecret(k))unsafe=true;visit(v);}};
  // Snapshots for each event kind are separate: added and done often repeat the
  // same prefix. Never concatenate those versions as though they were deltas.
  const saveParts=(stage,id,parts)=>{if(!snapshots.has(stage))snapshots.set(stage,new Map());const messages=snapshots.get(stage),key=String(id);if(messages.has(key)){unsafe=true;return;}messages.set(key,parts);};
  const textParts=item=>item?.type==='message'&&Array.isArray(item.content)?item.content.map(p=>typeof p?.text==='string'?p.text:''):null;
  function capture(event){
   if(event.type==='response.output_item.added'||event.type==='response.output_item.done'){const parts=textParts(event.item);if(parts){const id=event.item.id??event.output_index;if(id===undefined){unsafe=true;return;}saveParts(event.type,id,parts);}}
   if(event.type==='response.content_part.added'||event.type==='response.content_part.done'){if(typeof event.part?.text==='string'){const stage=event.type,rawId=event.item_id??event.output_index;if(rawId===undefined){unsafe=true;return;}const id=String(rawId);if(!snapshots.has(stage))snapshots.set(stage,new Map());const messages=snapshots.get(stage),parts=messages.get(id)||new Map();const index=event.content_index;if(!Number.isSafeInteger(index)||index<0||index>10000||parts.has(index)){unsafe=true;return;}parts.set(index,event.part.text);messages.set(id,parts);}}
   if(event.type==='response.completed'||event.type==='response.incomplete'){if(terminalSeen){unsafe=true;return;}terminalSeen=true;if(Array.isArray(event.response?.output)){const messages=new Map();for(const [index,item] of event.response.output.entries()){const parts=textParts(item);if(parts){const id=String(item.id??index);if(messages.has(id)){unsafe=true;return;}messages.set(id,parts);}}snapshots.set(event.type,messages);}}
  }
  function consumeFrame(){
   if(data.length){const raw=data.join('\n');if(raw!=='[DONE]'){let event;try{event=JSON.parse(raw);}catch{unsafe=true;return;}if(!event||typeof event!=='object'||Array.isArray(event)||event.type==='error'||event.type==='response.failed'||event.status==='failed'||event.response?.status==='failed'||event.error!=null||event.response?.error!=null){unsafe=true;return;}if(events.length>=MAX_EVENTS){unsafe=true;return;}visit(event);events.push(event);
    if(typeof event.delta==='string'){const key=String(event.type||'')+':'+String(event.item_id??event.output_index??'');if(!deltas.has(key))deltas.set(key,[]);deltas.get(key).push(event.delta);allDeltas.push(event.delta);}
    capture(event);
   }}data=[];frameBytes=0;lines=0;
  }
  // Parse all three SSE line separators; a CRLF split across chunks is already
  // reassembled in the byte buffer before decoding. Enforce limits per frame.
  const separators=/\r\n|\r|\n/g;let pos=0,match;
  while(!unsafe&&(match=separators.exec(input))){const line=input.slice(pos,match.index);pos=separators.lastIndex;frameBytes+=Buffer.byteLength(line)+match[0].length;if(frameBytes>MAX_FRAME||++lines>MAX_LINES||hasSecret(line)||/^event:\s*(?:error|response\.failed)\s*$/.test(line)){unsafe=true;break;}if(line===''){consumeFrame();continue;}if(line==='data'||line.startsWith('data:'))data.push(line==='data'?'':line.slice(5).replace(/^ /,''));}
  // Incomplete events cannot be safely checked or forwarded.
  if(pos!==input.length||data.length)unsafe=true;
  const snapshotText=parts=>parts instanceof Map?[...parts.entries()].sort((a,b)=>a[0]-b[0]).map(([,text])=>text).join(''):parts.join('');
  if([...deltas.values()].some(parts=>hasSecret(parts.join('')))||hasSecret(allDeltas.join(''))||[...snapshots.values()].some(messages=>hasSecret([...messages.values()].map(snapshotText).join(''))))unsafe=true;
  if(unsafe){this.push(failure);done();return;}for(const event of events)onEvent(event);this.push(input);done();
 }catch(e){done(e);}}});
}
module.exports={secretResponseFilter};
