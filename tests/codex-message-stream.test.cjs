'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCodexMessageStream}=require('../src/codex-message-stream.cjs');
const message=(type,id,text)=>({type,item:{id,type:'agent_message',text}});

test('reconciles complete snapshots, repeated completions and multiple message items',()=>{
 const events=[];const stream=createCodexMessageStream(event=>events.push(event));
 stream.accept(message('item.started','a','H'));
 stream.accept(message('item.updated','a','Hello'));
 stream.accept(message('item.completed','a','Hello'));
 stream.accept(message('item.completed','a','Hello'));
 stream.accept(message('item.completed','b',' world'));
 assert.equal(stream.completedText(),'Hello world');
 assert.deepEqual(events,[{type:'delta',text:'H'},{type:'delta',text:'ello'},{type:'delta',text:' world'}]);
});
test('handles revisions and does not count unfinished messages as completed',()=>{
 const events=[];const stream=createCodexMessageStream(event=>events.push(event));
 stream.accept(message('item.updated','a','bad'));
 stream.accept(message('item.completed','a','good'));
 stream.accept(message('item.updated','b','pending'));
 assert.equal(stream.text(),'goodpending');assert.equal(stream.completedText(),'good');
 assert.deepEqual(events,[{type:'delta',text:'bad'},{type:'replace',text:'good'},{type:'delta',text:'pending'}]);
 assert.equal(stream.accept({type:'item.updated',item:{type:'command_execution',id:'c'}}),false);
});
