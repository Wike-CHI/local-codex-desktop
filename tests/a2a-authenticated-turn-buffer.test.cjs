'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createAuthenticatedTurnBuffer} = require('../src/a2a-authenticated-turn-buffer.cjs');

const secret = 'synthetic-credential-xyz';
const owner = 'owner-one', revision = 'revision-one';
const make = (options = {}) => createAuthenticatedTurnBuffer({owner, revision, secrets:[secret], verifyBinding:()=>true, ...options});
const seal = buffer => buffer.seal({phase:'completed', revision});
const fails = fn => assert.throws(fn, {message:'A2A 认证结果无法安全处理'});

test('buffers an immutable copy and validates owner, terminal state and live binding', () => {
  let valid = true; const b = make({verifyBinding:()=>valid});
  const event = {type:'a2ui', owner, messages:[{version:'1.0', createSurface:{surfaceId:'s', dataModel:{name:'safe'}}}]};
  b.accept(event); event.messages[0].createSurface.dataModel.name = 'changed';
  const result = seal(b); assert.equal(result[0].messages[0].createSurface.dataModel.name, 'safe');
  assert.ok(Object.isFrozen(result)); assert.ok(Object.isFrozen(result[0].messages[0])); fails(()=>b.accept({type:'text',text:'later'}));
  const stale = make({verifyBinding:()=>valid}); stale.accept({type:'text',text:'safe'}); valid=false; fails(()=>seal(stale));
  fails(()=>make().seal({phase:'running',revision})); fails(()=>make().seal({phase:'completed',revision:'changed'}));
  fails(()=>make().accept({type:'a2ui',owner:'another-owner',messages:[]}));
});

test('rejects complete and split credentials in text, keys and values without returning partial data', () => {
  for (const construct of [
    b=>b.accept({type:'text',text:secret}),
    b=>{b.accept({type:'text',text:secret.slice(0,10)});b.accept({type:'text',text:secret.slice(10)});},
    b=>b.accept({type:'a2ui',owner,messages:[{[secret]:'safe'}]}),
    b=>b.accept({type:'a2ui',owner,messages:[{a:secret.slice(0,10),b:secret.slice(10)}]}),
    b=>{b.accept({type:'a2ui',owner,messages:[{a:secret.slice(0,10)}]});b.accept({type:'a2ui',owner,messages:[{b:secret.slice(10)}]});},
  ]) { const b=make(); fails(()=>construct(b)); fails(()=>seal(b)); }
});

test('separates independent owners, enforces limits and discards on cancellation or malformed data', () => {
  const first=make(), second=make({owner:'owner-two'}); first.accept({type:'text',text:secret.slice(0,10)}); second.accept({type:'text',text:secret.slice(10)});
  assert.equal(seal(first).length,1); assert.equal(seal(second).length,1);
  const small=make({maxMessages:1});small.accept({type:'text',text:'safe'});fails(()=>small.accept({type:'text',text:'safe'}));fails(()=>seal(small));
  fails(()=>make({maxBytes:10}).accept({type:'text',text:'safe'}));
  const stopped=make();stopped.accept({type:'text',text:'safe'});stopped.discard();fails(()=>seal(stopped));
  fails(()=>make().accept({type:'a2ui',owner,messages:[null]}));
});

test('checks shared visible content across text, model data and consecutive component updates', () => {
  const left=secret.slice(0,10),right=secret.slice(10);
  const model=value=>({type:'a2ui',owner,messages:[{version:'1.0',createSurface:{surfaceId:'surface',dataModel:{value}}}]});
  const component=value=>({type:'a2ui',owner,messages:[{version:'1.0',updateComponents:{surfaceId:'surface',components:[{id:'component-id',component:'Text',text:value}]}}]});
  for(const sequence of [
    [{type:'text',text:left},model(right)],
    [model(left),{type:'text',text:right}],
    [component(left),component(right)],
  ]) { const buffer=make();buffer.accept(sequence[0]);fails(()=>buffer.accept(sequence[1]));fails(()=>seal(buffer)); }
  const safe=make();safe.accept({type:'text',text:'normal '});safe.accept(model('message'));safe.accept(component(' shown'));assert.equal(seal(safe).length,3);
});
