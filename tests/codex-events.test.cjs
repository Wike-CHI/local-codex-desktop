'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createCodexEvents}=require('../src/codex-events.cjs');
test('SDK event snapshots are bounded, redacted and deduplicated per item',()=>{
 const events=[];const accept=createCodexEvents(x=>events.push(x),{turnId:'t',secrets:['private-password-value']});
 const update={type:'item.updated',item:{id:'1',type:'command_execution',status:'in_progress',aggregated_output:'Bearer abcdefghijklmnop private-password-value {"password":"secret-value"} AWS_SECRET_ACCESS_KEY=aws-value'}};
 accept(update);accept(update);accept({type:'item.completed',item:{...update.item,status:'completed'}});
 accept({type:'item.updated',item:{id:'2',type:'todo_list',items:[{text:'Check',completed:false}]}});
 accept({type:'item.completed',item:{id:'3',type:'reasoning',text:'summary'}});
 accept({type:'turn.completed',usage:{input_tokens:20,output_tokens:5,invalid:42}});
 assert.equal(events.length,5);assert.equal(events[0].id,'t:1');assert.doesNotMatch(events[0].text,/abcdefghijklmnop|private-password-value|secret-value|aws-value/);
 assert.deepEqual(events[2].items,[{text:'Check',completed:false}]);assert.deepEqual(events[4].usage,{input_tokens:20,output_tokens:5});
});
test('MCP details are bounded and redact nested sensitive fields and known secrets',()=>{
 const events=[];const secret='synthetic-known-secret',accept=createCodexEvents(x=>events.push(x),{secrets:[secret]});
 accept({type:'item.completed',item:{id:'a',type:'mcp_tool_call',server:'server',tool:'query',arguments:{token:'synthetic-token',nested:{authorization:'synthetic-auth'},query:'hello'},result:{text:'<img src=x> '+secret+'x'.repeat(50000)}}});
 assert.match(events[0].detail,/hello/);assert.match(events[0].detail,/<img/);assert.doesNotMatch(events[0].detail,/synthetic-token|synthetic-auth|synthetic-known-secret/);assert.ok(events[0].detail.length<=16000);
});
test('MCP structured fields and textual assignments share sensitive field rules',()=>{
 const names=['passphrase','passwd','private_key','auth','credential','authorization','cookie'];
 const argumentsObject=Object.fromEntries(names.map((name,index)=>[name,'synthetic-value-'+index]));
 const events=[];const accept=createCodexEvents(x=>events.push(x));
 accept({type:'item.completed',item:{id:'m',type:'mcp_tool_call',arguments:{...argumentsObject,text:names.map((name,index)=>`${name}=synthetic-text-${index}`).join(' '),author:'public-author'},result:{...argumentsObject}}});
 assert.doesNotMatch(events[0].detail,/synthetic-value-|synthetic-text-/);assert.match(events[0].detail,/public-author/);
});
test('MCP text hides sensitive headers and assignments across lines without hiding other headers',()=>{
 const events=[],accept=createCodexEvents(x=>events.push(x));
 const value=['Authorization: Basic c2VudGhldGljOnBhc3M=', 'coOKie: session=synthetic-cookie; tracking=synthetic-id', 'SET-cookie: sid=synthetic-set; HttpOnly', 'X-Request-Id: public-marker', 'passwd=synthetic-pass credential=synthetic-credential', '"Authorization":"Basic synthetic-json"'].join('\r\n');
 accept({type:'item.completed',item:{id:'m',type:'mcp_tool_call',server:'s',tool:'t',arguments:{text:value},result:{content:[{type:'text',text:value}]}}});
 const detail=events[0].detail;assert.doesNotMatch(detail,/c2VudGhldGljOnBhc3M|synthetic-cookie|synthetic-id|synthetic-set|synthetic-pass|synthetic-credential|synthetic-json/);assert.match(detail,/X-Request-Id: public-marker/);
});
test('command snapshots include bounded redacted command and exit code',()=>{
 const events=[],accept=createCodexEvents(x=>events.push(x),{secrets:['private-value']});
 const item={id:'cmd',type:'command_execution',command:'echo private-value <img src=x>',aggregated_output:'Bearer abcdefghijklmnop',status:'in_progress'};
 accept({type:'item.started',item});accept({type:'item.updated',item:{...item,aggregated_output:'output'}});accept({type:'item.completed',item:{...item,aggregated_output:'output',status:'failed',exit_code:3}});
 assert.equal(events.length,3);assert.match(events[0].command,/\[已隐藏\]/);assert.doesNotMatch(JSON.stringify(events),/private-value|abcdefghijklmnop/);assert.equal(events[2].exit_code,3);
 accept({type:'turn.completed',usage:{input_tokens:1,cache_write_input_tokens:3,reasoning_output_tokens:4,output_tokens:-1}});
 assert.deepEqual(events.at(-1).usage,{input_tokens:1,cache_write_input_tokens:3,reasoning_output_tokens:4});
});
test('long command snapshots retain the latest failure and redact before truncation',()=>{
 const events=[],secret='ALPHA_PRIVATE_VALUE',accept=createCodexEvents(x=>events.push(x),{secrets:[secret]});
 const item={id:'long',type:'command_execution',command:'build',status:'in_progress'};
 accept({type:'item.started',item:{...item,aggregated_output:'short output'}});
 accept({type:'item.updated',item:{...item,aggregated_output:'X'.repeat(395)+secret+'Y'.repeat(500000)+'BUILD FAILED: syntax error'}});
 assert.equal(events[0].text,'short output');
 assert.match(events[1].text,/BUILD FAILED: syntax error$/);assert.match(events[1].text,/已省略 \d+ 字符/);
 assert.doesNotMatch(events[1].text,/ALPHA|PRIVATE|VALUE/);assert.ok(events[1].text.length<=2000);
 accept({type:'item.completed',item:{...item,status:'failed',exit_code:1,aggregated_output:'X'.repeat(5000)+'TEST FAILED'}});
 assert.match(events[2].text,/TEST FAILED$/);assert.equal(events[2].exit_code,1);
 // The other boundary intersects the raw secret before redaction too.
 accept({type:'item.updated',item:{...item,aggregated_output:'Z'.repeat(2000)+secret+'T'.repeat(1490)}});
 assert.doesNotMatch(events[3].text,/ALPHA|PRIVATE|VALUE/);assert.match(events[3].text,/\[已隐藏\]/);
});
test('redaction covers assignment forms and long unbroken strings',()=>{
 const {clean}=require('../src/codex-events.cjs');
 const input=`{"password":"alpha",'api-key':'beta',"AWS_SECRET_ACCESS_KEY"=gamma, nested.access_token = delta} Bearer abcdefghijklmnop sk-abcdefghijklmnop`;
 const output=clean(input);assert.doesNotMatch(output,/alpha|beta|gamma|delta|abcdefghijklmnop/);
 assert.match(clean('prefix_token=hidden'),/prefix_token=\[已隐藏\]/);
 assert.match(clean('ordinary=value'),/ordinary=value/);
 for(const input of ['result=password=synthetic-pass','url=https://example.test/?token=synthetic-value','msg="password=synthetic-pass"','payload=api_key=synthetic-value']) {
  assert.doesNotMatch(clean(input),/synthetic-pass|synthetic-value/);
  assert.match(clean(input),/\[已隐藏\]/);
 }
 const events=[],accept=createCodexEvents(x=>events.push(x));
 accept({type:'item.updated',item:{id:'performance',type:'command_execution',aggregated_output:'password'.repeat(100000)+' BUILD FAILED'}});
 assert.match(events[0].text,/BUILD FAILED$/);
 const nested='result=password=synthetic-pass '.repeat(20000);
 const nestedClean=clean(nested);assert.doesNotMatch(nestedClean,/synthetic-pass/);
});
test('file changes show bounded redacted display-only paths and explicit omissions',()=>{
 const events=[];const accept=createCodexEvents(x=>events.push(x),{secrets:['private-password-value']});
 const changes=[{kind:'add',path:'src/a.js'},{kind:'update',path:'folder/private-password-value\nforged\u2028line\u2029paragraph'},{kind:'delete',path:'<img src=x onerror=alert(1)>'},{kind:'execute',path:'invalid'},...Array.from({length:25},(_,i)=>({kind:'update',path:'src/'+i+'x'.repeat(300)}))];
 accept({type:'item.completed',item:{id:'files',type:'file_change',status:'completed',changes}});
 assert.match(events[0].text,/新增 · src\/a\.js/);assert.match(events[0].text,/修改 · folder\/\[已隐藏\]\\u000a/);
 assert.match(events[0].text,/forged\\u2028line\\u2029paragraph/);assert.doesNotMatch(events[0].text,/[\u2028\u2029]/);
 assert.match(events[0].text,/删除 · <img/);assert.match(events[0].text,/另有 9 项未显示/);assert.match(events[0].text,/…/);
 assert.doesNotMatch(events[0].text,/private-password-value|execute|\nforged/);assert.ok(events[0].text.length<4000);
});
