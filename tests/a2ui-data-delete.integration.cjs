'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {_electron:electron}=require('playwright-core');

test('A2UI deletion replays safely and preserves dirty input',{timeout:30000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'a2ui-delete-'));
 const env={};for(const k of ['SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT'])if(typeof process.env[k]==='string')env[k]=process.env[k];
 env.PATH=path.join(process.env.SystemRoot||process.env.SYSTEMROOT,'System32');
 for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){env[k]=path.join(root,k.toLowerCase());fs.mkdirSync(env[k]);}
 let app;
 try{
  app=await electron.launch({executablePath:require('../src/runtime-paths.cjs').electronPath(),args:[path.resolve('tests/renderer-fixture.cjs'),`--user-data-dir=${path.join(root,'profile')}`],env});
  const page=await app.firstWindow();
  for(const file of ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js','node_modules/dompurify/dist/purify.min.js'])await page.addScriptTag({path:path.resolve(file)});
  const source=fs.readFileSync('renderer/message-renderer.js','utf8').replace('window.messageRenderer={render','window.testRevisionCount=dirty=>revisionByDraft.get(dirty)?.size||0;window.messageRenderer={render');
  await page.addScriptTag({content:source});
  await page.evaluate(()=>{window.reset=()=>{const out=document.querySelector('#out');out.replaceChildren();window.ctx=window.messageRenderer.createContext();};window.put=msg=>{const n=document.createElement('div');document.querySelector('#out').append(n);window.messageRenderer.render(n,'```a2ui\n'+JSON.stringify(msg)+'\n```',window.ctx);};window.reset();});
  const make=(data,components=[{id:'root',component:'Text',text:{'@path':'/profile'}}])=>({version:'1.0',createSurface:{surfaceId:'s',dataModel:data,components}});
  const update=(path,value)=>({version:'1.0',updateDataModel:{surfaceId:'s',path,value}});
  await page.evaluate(x=>window.put(x),make({profile:{name:'Alice','a/b':1,'t~k':2,keep:true}}));
  for(const p of ['/profile/name','/profile/a~1b','/profile/t~0k','/missing/deeper'])await page.evaluate(x=>window.put(x),update(p,null));
  assert.equal(await page.locator('.a2ui-surface').innerText(),'{"keep":true}');
  for(const x of [{version:'1.0',updateDataModel:{surfaceId:'s',path:'/profile/keep'}},update('profile/keep',null),update('/profile/~2',null),update('/__proto__/x',null)])await page.evaluate(x=>window.put(x),x);
  assert.equal(await page.locator('.a2ui-error').count(),4);assert.equal(await page.locator('.a2ui-surface').innerText(),'{"keep":true}');
  await page.evaluate(x=>window.put(x),update('/',{profile:{new:'root'}}));assert.equal(await page.locator('.a2ui-surface').innerText(),'{"new":"root"}');
  await page.evaluate(x=>window.put(x),update('/',null));assert.equal(await page.locator('.a2ui-surface').innerText(),'');
  await page.evaluate(()=>window.reset());await page.evaluate(x=>window.put(x),make({profile:['a','b']}));
  await page.evaluate(x=>window.put(x),update('/profile/0',null));assert.match(await page.locator('.a2ui-error').innerText(),/不支持删除数组元素/);assert.equal(await page.locator('.a2ui-surface').innerText(),'["a","b"]');
  await page.evaluate(()=>window.reset());await page.evaluate(x=>window.put(x),make({profile:{name:'Alice'}},[{id:'root',component:'Column',children:['field','submit']},{id:'field',component:'TextField',label:'名字',value:{'@path':'/profile/name'},'@checks':[{condition:{'@call':'required',args:{value:{'@path':'/profile/name'}}}}]},{id:'submit',component:'Button',child:'caption',action:{event:{name:'submit',context:{name:{'@path':'/profile/name'}}}}},{id:'caption',component:'Text',text:'提交'}]));
  await page.getByLabel('名字').fill('草稿');await page.evaluate(x=>window.put(x),update('/profile/name',null));
  assert.equal(await page.getByLabel('名字').inputValue(),'草稿');assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);
  await page.evaluate(()=>window.reset());await page.evaluate(x=>window.put(x),make({profile:{name:'Alice'}},[{id:'root',component:'Column',children:['field','submit']},{id:'field',component:'TextField',label:'名字',value:{'@path':'/profile/name'}},{id:'submit',component:'Button',child:'caption',action:{event:{name:'submit',context:{name:{'@path':'/profile/name'}}}}},{id:'caption',component:'Text',text:'提交'}]));
  await page.evaluate(()=>window.put({version:'1.0',createSurface:{surfaceId:'other',components:[{id:'root',component:'Button',child:'label',action:{event:{name:'other'}}},{id:'label',component:'Text',text:'其他'}]}}));
  await page.getByLabel('名字').fill('草稿');assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  await page.evaluate(x=>window.put(x),update('/profile/name',null));
  assert.equal(await page.getByLabel('名字').inputValue(),'草稿');assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);assert.equal(await page.getByRole('button',{name:'其他'}).isEnabled(),true);assert.match(await page.locator('.a2ui-conflict:not([hidden])').innerText(),/冲突/);
  await page.getByLabel('名字').fill('草稿已确认');assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);assert.equal(await page.locator('.a2ui-conflict:not([hidden])').count(),0);
  await page.evaluate(x=>window.put(x),update('/',null));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);assert.equal(await page.getByLabel('名字').inputValue(),'草稿已确认');
  await page.getByLabel('名字').fill('根已删除后的新输入');assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);assert.equal(await page.getByLabel('名字').inputValue(),'根已删除后的新输入');assert.equal(await page.evaluate(()=>window.ctx.dirty.get('s').get(1).get('/profile/name')),'根已删除后的新输入');
  await page.evaluate(()=>{window.lastAction=null;window.lastActionInfo=null;document.querySelector('#out').addEventListener('a2ui-action',e=>{window.lastAction=e.detail.context;window.lastActionInfo={sourceComponentId:e.detail.sourceComponentId,timestamp:e.detail.timestamp};});});await page.getByRole('button',{name:'提交'}).click();assert.equal((await page.evaluate(()=>window.lastAction)).name,'根已删除后的新输入');const info=await page.evaluate(()=>window.lastActionInfo);assert.equal(info.sourceComponentId,'submit');assert.ok(Number.isFinite(Date.parse(info.timestamp)));
  await page.evaluate(()=>{const saved=[...window.ctx.dirty].map(([s,groups])=>[s,[...groups].map(([g,edits])=>[g,[...edits]])]);window.reset();window.ctx=window.messageRenderer.createContext(new Map(saved.map(([s,groups])=>[s,new Map(groups.map(([g,items])=>[g,new Map(items)]))])));});
  await page.evaluate(x=>window.put(x),make({profile:{name:'Alice'}},[{id:'root',component:'Column',children:['field','submit']},{id:'field',component:'TextField',label:'名字',value:{'@path':'/profile/name'}},{id:'submit',component:'Button',child:'caption',action:{event:{name:'submit',context:{name:{'@path':'/profile/name'}}}}},{id:'caption',component:'Text',text:'提交'}]));
  assert.equal(await page.getByLabel('名字').inputValue(),'根已删除后的新输入');assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);await page.getByRole('button',{name:'保留草稿并确认'}).click();assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);
  await page.evaluate(x=>window.put(x),update('/profile/name','A'.repeat(6000)));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);await page.getByRole('button',{name:'保留草稿并确认'}).click();assert.equal(await page.getByRole('button',{name:'提交'}).isEnabled(),true);assert.equal(await page.getByLabel('名字').inputValue(),'根已删除后的新输入');
  await page.evaluate(x=>window.put(x),update('/profile/name','A'.repeat(5999)+'B'));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);
  await page.evaluate(x=>window.put(x),update('/profile',42));assert.equal(await page.getByRole('button',{name:'提交'}).isDisabled(),true);await page.getByLabel('名字').fill('祖先被替换后输入');await page.getByRole('button',{name:'提交'}).click();assert.equal((await page.evaluate(()=>window.lastAction)).name,'祖先被替换后输入');
  await page.evaluate(()=>window.reset());
  for(const id of ['s','other'])await page.evaluate(id=>window.put({version:'1.0',createSurface:{surfaceId:id,dataModel:{name:'x'},components:[{id:'root',component:'TextField',label:id,value:{'@path':'/name'}}]}}),id);
  await page.getByLabel('s',{exact:true}).fill('s draft');await page.getByLabel('other',{exact:true}).fill('other draft');assert.equal(await page.evaluate(()=>window.testRevisionCount(window.ctx.dirty)),2);
  await page.evaluate(()=>window.put({version:'1.0',deleteSurface:{surfaceId:'s'}}));assert.equal(await page.evaluate(()=>window.testRevisionCount(window.ctx.dirty)),1);assert.equal(await page.getByLabel('other',{exact:true}).inputValue(),'other draft');
  await page.evaluate(()=>window.reset());await page.evaluate(()=>window.put({version:'1.0',createSurface:{surfaceId:'list',dataModel:{rows:[{name:'first'}]},components:[{id:'root',component:'List',children:{path:'/rows',componentId:'field'}},{id:'field',component:'TextField',label:'行',value:{'@path':'name'}}]}}));
  await page.getByLabel('行').fill('row draft');assert.equal(await page.evaluate(()=>window.testRevisionCount(window.ctx.dirty)),1);
  await page.evaluate(()=>window.put({version:'1.0',updateDataModel:{surfaceId:'list',path:'/rows',value:[{name:'next'}]}}));assert.equal(await page.evaluate(()=>window.testRevisionCount(window.ctx.dirty)),0);assert.equal(await page.getByLabel('行').inputValue(),'next');assert.equal(await page.locator('.a2ui-conflict:not([hidden])').count(),0);
 }finally{if(app)await app.close().catch(()=>{});const target=path.resolve(root);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('a2ui-delete-')||fs.lstatSync(target).isSymbolicLink())throw Error('unsafe test cleanup');fs.rmSync(target,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
