'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {beginTurn,recordTool,finishTurn}=require('../src/codex-checkpoint.cjs');
test('SDK 工具状态随 checkpoint 记录且不泄露已知密钥',()=>{
 let cp=beginTurn({mode:'codex',target:{providerMode:'local',baseUrl:'http://127.0.0.1:1235/v1',model:'mock'}});
 cp=recordTool(cp,{type:'item.started',item:{id:'tool-1',type:'mcp_tool_call',status:'in_progress'}},['API-SECRET']);
 cp=recordTool(cp,{type:'item.completed',item:{id:'tool-1',type:'mcp_tool_call',status:'completed',result:{content:[{text:'API-SECRET'}]}}},['API-SECRET']);
 assert.equal(cp.tools.length,1);assert.equal(cp.tools[0].status,'completed');assert.doesNotMatch(JSON.stringify(cp),/API-SECRET/);assert.equal(finishTurn(cp,'completed').phase,'completed');
});

test('带引号或反斜杠的密钥不会进入 checkpoint 或破坏 JSON',()=>{
 const cp=beginTurn({mode:'codex',target:{providerMode:'cloud',baseUrl:'https://example.invalid/v1',model:'m'}});
 const secret='api"part\\end';const event={type:'item.completed',item:{id:'1',type:'mcp_tool_call',status:'completed',result:{[secret]:`prefix-${secret}-suffix`}}};
 const output=recordTool(cp,event,[secret]);assert.doesNotMatch(JSON.stringify(output),/api/);assert.equal(output.tools[0].item.result['[已隐藏密钥]'],'prefix-[已隐藏密钥]-suffix');
});
