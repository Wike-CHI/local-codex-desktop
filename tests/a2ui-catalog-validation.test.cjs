'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateComponent}=require('../src/a2ui-catalog-validate.cjs');
test('local catalog accepts declared components and rejects unsupported shapes',()=>{
 for(const component of [
  {id:'root',component:'Column',children:['label','field','button']},
  {id:'label',component:'Text',text:'Hello'},
  {id:'field',component:'TextField',value:{'@path':'/name'}},
  {id:'check',component:'CheckBox',value:{'@path':'/ok'}},
  {id:'button',component:'Button',child:'label',action:{event:{name:'submit',context:{name:{'@path':'/name'}}}}}
 ])assert.equal(validateComponent(component),true);
 for(const component of [
  {id:'x',component:'Text',text:{'@path':'/bad~2'}},
  {id:'x',component:'TextField',value:{'@path':'/__proto__/value'}},
  {id:'x',component:'ChoicePicker',value:{'@path':'/choice'}},
  {id:'x',component:'Column',children:{path:'/items',componentId:'item'}},
  {id:'x',component:'TextField',value:{'@path':'/name'},'@checks':[]},
  {id:'x',component:'Text',text:'x',unknown:true}
 ])assert.equal(validateComponent(component),false);
});
