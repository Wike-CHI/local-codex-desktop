'use strict';
// Conservative server-side validation: unsupported component forms fail closed.
const INPUTS=new Set(['TextField','CheckBox','Slider','DateTimeInput','ChoicePicker']);
function get(model,path){if(typeof path!=='string'||path.length>2048||!path.startsWith('/')||path.length<2||/~(?![01])/.test(path))throw Error('A2UI 校验路径无效');let value=model;for(const part of path.slice(1).split('/')){const key=part.replace(/~1/g,'/').replace(/~0/g,'~');if(!key||['__proto__','prototype','constructor'].includes(key))throw Error('A2UI 校验路径无效');if(!value||typeof value!=='object'||!Object.hasOwn(value,key))return undefined;value=value[key];}return value;}
function boolResult(v){if(typeof v==='boolean')return v;if(v&&typeof v==='object'&&!Array.isArray(v)&&typeof v.valid==='boolean'&&(!Object.hasOwn(v,'severity')||['error','warning','info'].includes(v.severity))&&(!Object.hasOwn(v,'message')||typeof v.message==='string'))return v.valid;return undefined;}
function requiredValue(value,model,budget,depth,allowBinding=true){
 if(++budget.n>64||depth>8)throw Error('A2UI 校验过于复杂');
 if(value===null||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&value.length<=2048)return value;
 if(!value||typeof value!=='object')throw Error('不支持此 A2UI 校验');
 if(Array.isArray(value)){if(value.length>32)throw Error('不支持此 A2UI 校验');for(const item of value)requiredValue(item,model,budget,depth+1,false);return value;}
 const keys=Object.keys(value);if(keys.length===1&&keys[0]==='@path'){if(!allowBinding)throw Error('不支持此 A2UI 校验');return get(model,value['@path']);}
 if(keys.length>32||keys.some(k=>k.startsWith('@')||['__proto__','prototype','constructor'].includes(k)))throw Error('不支持此 A2UI 校验');
 for(const key of keys)requiredValue(value[key],model,budget,depth+1,false);return value;
}
function evaluate(expr,model,top=false,budget={n:0},depth=0){
 if(++budget.n>64||depth>8)throw Error('A2UI 校验过于复杂');
 if(typeof expr==='boolean'&&!top)return expr;
 if(!expr||typeof expr!=='object'||Array.isArray(expr))throw Error('不支持此 A2UI 校验');
 const keys=Object.keys(expr);if(keys.length===1&&keys[0]==='@path'){const value=get(model,expr['@path']);const result=boolResult(value);if(typeof result!=='boolean')throw Error('A2UI 校验结果无效');if(top&&result===false&&value&&typeof value==='object'&&['warning','info'].includes(value.severity))return true;return result;}
 if(keys.length!==2||!Object.hasOwn(expr,'@call')||!Object.hasOwn(expr,'args')||!expr.args||typeof expr.args!=='object'||Array.isArray(expr.args))throw Error('不支持此 A2UI 校验');
 const args=expr.args,ak=Object.keys(args),call=expr['@call'];
 if(call==='required'&&ak.length===1&&ak[0]==='value'){const v=requiredValue(args.value,model,budget,depth+1);return v!==null&&v!==undefined&&v!==''&&!(Array.isArray(v)&&v.length===0);}
 if(call==='not'&&ak.length===1&&ak[0]==='value')return !evaluate(args.value,model,false,budget,depth+1);
 if((call==='and'||call==='or')&&ak.length===1&&ak[0]==='values'&&Array.isArray(args.values)&&args.values.length>=2&&args.values.length<=32){const values=args.values.map(v=>evaluate(v,model,false,budget,depth+1));return call==='and'?values.every(Boolean):values.some(Boolean);}
 throw Error('不支持此 A2UI 校验');
}
function listPath(ref,scope){
 if(typeof ref!=='string'||/~(?![01])/.test(ref))throw Error('A2UI 列表路径无效');
 const path=ref===''?(scope||'/'):(ref.startsWith('/')?ref:scope+'/'+ref);
 if(path.length>2048||path.split('/').slice(1).some(k=>['__proto__','prototype','constructor'].includes(k.replace(/~1/g,'/').replace(/~0/g,'~'))))throw Error('A2UI 列表路径无效');return path;
}
function listValue(data,path){if(path==='/')return data;let v=data;for(const part of path.slice(1).split('/')){const key=part.replace(/~1/g,'/').replace(/~0/g,'~');if(!v||typeof v!=='object'||!Object.hasOwn(v,key))return undefined;v=v[key];}return v;}
function reachable(components,budget={count:0},strict=true,data={}){
 const seen=new Set(),stack=[{id:'root',parents:new Set(),scope:''}];
 const editable=[...components.values()].filter(c=>INPUTS.has(c.component)&&typeof c.value?.['@path']==='string').map(c=>({path:c.value['@path'],type:c.component}));
 while(stack.length){const {id,parents,scope}=stack.pop();if(++budget.count>1000)throw Error('A2UI 渲染数量超过限制');if(parents.has(id)||parents.size>64){if(strict)throw Error('A2UI 组件循环或层级过深');continue;}const c=components.get(id);if(!c){if(strict)throw Error('A2UI 子组件不存在');continue;}seen.add(id);const next=new Set(parents);next.add(id);let children=[];
  if(['Column','Row','List'].includes(c.component)){
   if(Array.isArray(c.children)){if(strict&&c.children.length>100)throw Error('A2UI 子组件数量超过限制');children=c.children.slice(0,100).map(child=>({id:child,scope}));}
   else if(!strict&&c.children&&typeof c.children.path==='string'&&typeof c.children.componentId==='string'){
    const path=listPath(c.children.path,scope),value=listValue(data,path);let count=Array.isArray(value)?value.length:0;
    // Nonsync drafts are unavailable here. Array index or length writes can
    // expand a list far beyond the initial model; never assume a 100-item cap.
    for(const item of editable){const p=item.path;if(!p.startsWith('/')){count=1001;break;}if(p===path){if(item.type==='ChoicePicker')count=Math.max(count,100);continue;}const prefix=path==='/'?'/':path+'/';if(!p.startsWith(prefix))continue;const first=p.slice(prefix.length).split('/')[0].replace(/~1/g,'/').replace(/~0/g,'~');if(first==='length'){count=1001;break;}if(/^(0|[1-9]\d*)$/.test(first)){const index=Number(first);count=Math.max(count,Number.isSafeInteger(index)?index+1:1001);}}
    if(count>1000-budget.count)throw Error('A2UI 渲染数量超过限制');
    children=Array.from({length:count},(_,i)=>({id:c.children.componentId,scope:path+'/'+i}));
   }else throw Error('暂不支持动态表单路径');
  }else if(c.component==='Card'||c.component==='Button')children=c.child?[{id:c.child,scope}]:[];
  else if(['Modal','Tabs','ChoicePicker'].includes(c.component)){if(strict&&c.component!=='ChoicePicker')throw Error('暂不支持此表单容器');if(c.component==='ChoicePicker'){if(strict&&(!Array.isArray(c.options)||c.options.length>100||c.options.some(o=>typeof o?.value!=='string')||new Set(c.options.map(o=>o.value)).size!==c.options.length||c.variant!==undefined&&!['singleSelection','multipleSelection'].includes(c.variant)))throw Error('A2UI 选项无效');if(c.filterable===true)budget.count+=2;budget.count+=Array.isArray(c.options)?Math.min(c.options.length,100):0;}else if(c.component==='Modal')children=[c.trigger,c.content].filter(x=>typeof x==='string').map(child=>({id:child,scope}));else{const tabs=Array.isArray(c.tabs)?c.tabs.slice(0,100):[];budget.count+=tabs.length;children=tabs.map(t=>t?.child).filter(x=>typeof x==='string').map(child=>({id:child,scope}));}if(budget.count>1000)throw Error('A2UI 渲染数量超过限制');}
  for(const child of children){if(typeof child.id!=='string'){if(strict)throw Error('A2UI 子组件无效');continue;}stack.push({...child,parents:next});}
 }
 return seen;
}
function validateRenderedSurfaces(surfaces,targets){const budget={count:0};for(const [id,surface] of surfaces)reachable(surface.components,budget,targets.has(id),surface.data);}
function validDateTime(component,value){
 if(typeof value!=='string')return false;if(value==='')return true;
 if(component.enableDate&&component.enableTime)return true; // Renderer uses a plain text input.
 if(component.enableDate){const m=/^(\d{4,32})-(\d{2})-(\d{2})$/.exec(value);if(!m)return false;const year=BigInt(m[1]),month=Number(m[2]),day=Number(m[3]);if(year<1n||month<1||month>12)return false;const leap=year%4n===0n&&(year%100n!==0n||year%400n===0n),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];return day>=1&&day<=days[month-1];}
 if(component.enableTime)return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(value);
 return false;
}
function assertDateTimeTypeVerifiable(component,initial){
 // Renderer chooses the input type once when it builds the component. When
 // an invalid initial value makes it fall back to text, a later repaint can
 // change that type based on local dirty state. The backend has no trusted
 // record of that DOM lifetime, so do not guess which values the user could
 // enter; preserve the draft and ask the caller to repair the model first.
 if(component.enableDate&&component.enableTime)return;
 const value=String(initial??'');if(!value)return;
 if(component.enableDate&&!/^\d{4}-\d{2}-\d{2}$/.test(value)||component.enableTime&&!/^\d{2}:\d{2}(:\d{2})?$/.test(value))throw Error('日期或时间控件因初始值使用文本回退，暂无法安全验证；请先让代理修正初始值，草稿会保留');
}
function validSlider(component,value){
 const min=Number.isFinite(component.min)?component.min:0,max=Number.isFinite(component.max)?component.max:100;
 if(typeof value!=='number'||!Number.isFinite(value)||max<min||value<min||value>max)return false;
 const step=Number.isInteger(component.steps)&&component.steps>0&&max>min?(max-min)/component.steps:1;
 if(!Number.isFinite(step)||step<=0)return false;
 const scaled=(value-min)/step;if(!Number.isFinite(scaled)||Math.abs(scaled)>Number.MAX_SAFE_INTEGER)return false;
 // Range inputs use decimal steps; allow floating representation error, but
 // reject configurations whose numeric precision cannot distinguish steps.
 const tolerance=Math.max(Math.abs(step)*1e-9,Number.EPSILON*Math.max(1,Math.abs(min),Math.abs(max),Math.abs(value))*4);
 if(tolerance>Math.abs(step)*1e-6)return false;
 return Math.abs(value-(min+Math.round(scaled)*step))<=tolerance;
}
function validateControlValue(c,value,initial){
 if(c.component==='DateTimeInput')assertDateTimeTypeVerifiable(c,initial);
 if(c.component==='ChoicePicker'){if(!Array.isArray(c.options)||c.options.length>100||c.options.some(o=>typeof o?.value!=='string')||new Set(c.options.map(o=>o.value)).size!==c.options.length||c.variant!==undefined&&!['singleSelection','multipleSelection'].includes(c.variant))throw Error('A2UI 选项无效');const options=c.options.map(o=>o.value),positions=Array.isArray(value)?value.map(v=>options.indexOf(v)):[];if(!Array.isArray(value)||value.length>100||c.variant!=='multipleSelection'&&value.length>1||value.some(v=>typeof v!=='string')||positions.some((p,i)=>p<0||i>0&&p<=positions[i-1]))throw Error('草稿值不符合输入控件');}
 if(c.component==='CheckBox'&&typeof value!=='boolean'||c.component==='TextField'&&typeof value!=='string'||c.component==='DateTimeInput'&&!validDateTime(c,value)||c.component==='Slider'&&!validSlider(c,value))throw Error('草稿值不符合输入控件');
}
function validateDrafts(surface,entries){
 const visible=reachable(surface.components),bindings=new Map();
 for(const id of visible){const c=surface.components.get(id);if(!INPUTS.has(c.component))continue;
  if(['enabled','disabled','visible','readOnly','readonly'].some(k=>Object.hasOwn(c,k)))throw Error('暂不支持此输入控件状态');
  if(c.component==='DateTimeInput'&&!c.enableDate&&!c.enableTime)continue;
  const ref=c.value;if(!ref||typeof ref!=='object'||Array.isArray(ref)||Object.keys(ref).length!==1||typeof ref['@path']!=='string'||!ref['@path'].startsWith('/'))continue;
  const path=ref['@path'];get(surface.data,path);if(!bindings.has(path))bindings.set(path,[]);bindings.get(path).push(c);
 }
 for(const [path,value] of entries){const controls=bindings.get(path);if(!controls?.length)throw Error('草稿路径不是可编辑字段');for(const c of controls)validateControlValue(c,value,get(surface.data,path));}
}
function validateChecks(surface,button,model){const components=[...surface.components.values()];let count=0;for(const c of components){if(Object.hasOwn(c,'checks')&&(!Array.isArray(c.checks)||c.checks.length||Object.hasOwn(c,'@checks')&&(!Array.isArray(c['@checks'])||c['@checks'].length)))throw Error('不支持此 A2UI 校验');if(!Object.hasOwn(c,'@checks'))continue;const rules=c['@checks'];if(!Array.isArray(rules)||rules.length>50||(rules.length&&!(INPUTS.has(c.component)||c.component==='Button')))throw Error('不支持此 A2UI 校验');count+=rules.length;if(count>128)throw Error('A2UI 校验过多');for(const rule of rules){if(!rule||typeof rule!=='object'||Array.isArray(rule)||Object.keys(rule).some(k=>!['condition','message'].includes(k))||Object.hasOwn(rule,'message')&&(typeof rule.message!=='string'||rule.message.length>2048))throw Error('不支持此 A2UI 校验');const updated=evaluate(rule.condition,model,true);if((INPUTS.has(c.component)||c===button)&&!updated)throw Error('A2UI 校验未通过');}}
}
module.exports={validateDrafts,validateChecks,reachable,validateRenderedSurfaces,validateControlValue};
