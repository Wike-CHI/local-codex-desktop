'use strict';
(() => {
 const status=document.getElementById('status'),host=document.getElementById('terminal');
 if(!window.detachedTerminal||!window.Terminal||!window.FitAddon?.FitAddon){status.textContent='终端组件不可用';return;}
 const terminal=new window.Terminal({scrollback:3000,convertEol:false,disableStdin:false}),fit=new window.FitAddon.FitAddon();
 terminal.loadAddon(fit);
 terminal.parser.registerOscHandler(52,()=>true);
 terminal.parser.registerOscHandler(8,()=>true);
 terminal.open(host);
 let ready=false,ended=false,previous='';
 function resize(){if(!ready||ended)return;try{fit.fit();const {cols,rows}=terminal,key=`${cols}:${rows}`;if(key===previous)return;previous=key;Promise.resolve(window.detachedTerminal.resize(cols,rows)).catch(()=>{previous='';status.textContent='终端尺寸更新失败';});}catch{status.textContent='终端尺寸更新失败';}}
 window.detachedTerminal.onEvent(event=>{
  if(event.type==='ready'){ready=true;status.textContent='终端运行中';resize();terminal.focus();}
  else if(event.type==='data'&&typeof event.text==='string'&&!ended)terminal.write(event.text);
  else if(event.type==='error')status.textContent='终端错误：'+String(event.message||'未知错误').slice(0,500);
  else if(event.type==='exit'){ended=true;status.textContent='终端已结束'+(Number.isInteger(event.exitCode)?'，退出码 '+event.exitCode:'');}
  else if(event.type==='copy-selection'){const text=terminal.getSelection();if(text)navigator.clipboard.writeText(text).catch(()=>{status.textContent='复制失败';});}
 });
 new ResizeObserver(resize).observe(host);
})();
