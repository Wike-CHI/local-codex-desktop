'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createResponsesPreview}=require('../src/responses-preview.cjs');
test('only assistant text is previewed, isolated items are cleared',()=>{
 const seen=[];const preview=createResponsesPreview(t=>seen.push(t));
 preview.accept({type:'response.output_text.delta',item_id:'x',delta:'not declared'});
 preview.accept({type:'response.output_item.added',item:{type:'function_call',id:'x'}});
 preview.accept({type:'response.output_text.delta',item_id:'x',delta:'secret'});
 preview.accept({type:'response.output_item.added',item:{type:'message',role:'assistant',id:'m'}});
 preview.accept({type:'response.reasoning_text.delta',item_id:'m',delta:'reasoning'});
 preview.accept({type:'response.output_text.delta',item_id:'m',delta:'Hello'});
 preview.accept({type:'response.output_text.delta',item_id:'m',delta:' world'});
 preview.accept({type:'response.output_item.done',item:{id:'m'}});preview.close();
 assert.deepEqual(seen,['Hello','Hello world','']);
});
