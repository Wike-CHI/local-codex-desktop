'use strict';
(() => {
  const api=window.localAI;
  const dialog=document.getElementById('cloud-team-dialog');
  const form=document.getElementById('cloud-team-form');
  const list=document.getElementById('cloud-team-providers');
  const error=document.getElementById('cloud-team-error');
  const status=document.getElementById('cloud-team-status');
  const save=document.getElementById('cloud-team-save');
  const known=[['deepseek','DeepSeek'],['kimi','Kimi'],['minimax','MiniMax']];
  let rows=[];
  function element(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
  function label(text,control){const e=element('label','field',text);e.append(control);return e;}
  function clearSecrets(){for(const r of rows)r.key.value='';}
  function setDisabled(value){save.disabled=value;document.getElementById('cloud-team-cancel').disabled=value;document.getElementById('cloud-team-close').disabled=value;}
  function render(state){
    clearSecrets();rows=[];list.replaceChildren();const providers=Array.isArray(state?.providers)?state.providers:[];
    for(const [id,name] of known){
      const current=providers.find(x=>x.provider===id)||{};
      const box=element('section','cloud-provider');const heading=element('div','cloud-provider-heading');const title=element('h3',null,name);
      const enabled=document.createElement('input');enabled.type='checkbox';enabled.checked=current.enabled===true;enabled.setAttribute('aria-label',`启用 ${name}`);
      const toggle=element('label','cloud-provider-toggle');toggle.append(enabled,document.createTextNode('启用'));heading.append(title,toggle);box.append(heading);
      const grid=element('div','cloud-provider-grid');
      const region=document.createElement('select');for(const [value,text] of [['cn','中国大陆'],['global','国际']]){const option=element('option',null,text);option.value=value;region.append(option);}region.value=current.region==='global'?'global':'cn';
      const model=document.createElement('input');model.type='text';model.value=typeof current.model==='string'?current.model:'';model.placeholder=id==='deepseek'?'例如 deepseek-flash':'输入该服务模型 ID';model.autocomplete='off';
      const key=document.createElement('input');key.type='password';key.autocomplete='new-password';key.placeholder=current.hasKey?'已配置，留空保持不变':'输入 API 密钥';key.setAttribute('aria-label',`${name} API 密钥`);
      const stateLabel=element('small','cloud-key-status',current.hasKey?'已保存密钥':'未配置密钥');
      const clear=document.createElement('input');clear.type='checkbox';clear.setAttribute('aria-label',`删除 ${name} 密钥`);
      const clearLabel=element('label','cloud-clear');clearLabel.append(clear,document.createTextNode('删除已保存的密钥'));
      const keyWrap=element('div','cloud-key-wrap');keyWrap.append(key,stateLabel,clearLabel);
      grid.append(label('区域',region),label('模型 ID',model),label('API 密钥',keyWrap));box.append(grid);list.append(box);
      rows.push({provider:id,enabled,region,model,key,clear,hasKey:current.hasKey===true});
    }
  }
  async function open(){error.textContent='';status.textContent='正在读取配置…';dialog.showModal();try{if(!api?.getCloudTeam)throw new Error('当前版本尚未提供云端配置接口');render(await api.getCloudTeam());status.textContent='';}catch(e){status.textContent='';error.textContent=e?.message||'无法读取云端配置';save.disabled=true;}}
  document.getElementById('cloud-team-open').addEventListener('click',open);
  for(const id of ['cloud-team-close','cloud-team-cancel'])document.getElementById(id).addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{clearSecrets();error.textContent='';status.textContent='';save.disabled=false;});
  form.addEventListener('submit',async e=>{
    e.preventDefault();error.textContent='';status.textContent='';
    const secrets=rows.map(r=>r.key.value).filter(Boolean);
    try{
      const providers=rows.map(r=>{const item={provider:r.provider,enabled:r.enabled.checked,region:r.region.value,model:r.model.value.trim(),clearKey:r.clear.checked};if(r.key.value)item.apiKey=r.key.value;if(item.clearKey&&item.apiKey)throw new Error('不能同时填写新密钥并删除密钥');if(item.enabled&&!item.model)throw new Error('启用服务前请填写模型 ID');if(item.enabled&&((item.clearKey&&!item.apiKey)||(!r.hasKey&&!item.apiKey)))throw new Error('启用服务前请配置 API 密钥');return item;});
      setDisabled(true);status.textContent='正在保存…';const result=await api.saveCloudTeam({providers});render(result);status.textContent='配置已保存，下一轮代理请求生效。';
    }catch(e){let text=String(e?.message||'保存失败');for(const secret of secrets)text=text.split(secret).join('[已隐藏]');error.textContent=text;status.textContent='';}finally{clearSecrets();setDisabled(false);}
  });
})();
