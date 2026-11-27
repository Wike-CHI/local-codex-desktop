'use strict';
(() => {
 const languages=Object.freeze({js:'javascript',mjs:'javascript',cjs:'javascript',jsx:'javascript',ts:'typescript',tsx:'typescript',py:'python',json:'json',css:'css',html:'markup',htm:'markup',xml:'markup',sh:'bash',bash:'bash'});
 const MAX_CHARS=24000, MAX_LINE=2000;
 function languageFor(file) {const name=String(file||'').split(/[\\/]/).pop();const index=name.lastIndexOf('.');return index<0?null:languages[name.slice(index+1).toLowerCase()]||null;}
 function attach(textarea, pre, code, wrapper){
  let file='',frame=0,timer=0,composing=false;
  const cancel=()=>{if(frame)cancelAnimationFrame(frame);if(timer)clearTimeout(timer);frame=0;timer=0;};
  function render(){cancel();if(composing)return;const value=textarea.value, lang=languageFor(file);
   if(!lang||!window.Prism?.languages?.[lang]||!window.DOMPurify||value.length>MAX_CHARS||value.split('\n').some(line=>line.length>MAX_LINE)){wrapper.classList.remove('syntax-active');code.textContent='';return;}
   try {const html=window.Prism.highlight(value,window.Prism.languages[lang],lang);code.innerHTML=window.DOMPurify.sanitize(html,{ALLOWED_TAGS:['span'],ALLOWED_ATTR:['class']});wrapper.classList.add('syntax-active');sync();}
   catch{wrapper.classList.remove('syntax-active');code.textContent='';}
  }
  function sync(){pre.scrollTop=textarea.scrollTop;pre.scrollLeft=textarea.scrollLeft;}
  function schedule(){if(frame||timer)return;frame=requestAnimationFrame(render);timer=setTimeout(render,100);}
  textarea.addEventListener('input',schedule);textarea.addEventListener('scroll',sync);
  textarea.addEventListener('compositionstart',()=>{composing=true;cancel();wrapper.classList.remove('syntax-active');});
  textarea.addEventListener('compositionend',()=>{composing=false;schedule();});
  return {open(path){file=path;render();},clear(){cancel();file='';code.textContent='';wrapper.classList.remove('syntax-active');},refresh:render};
 }
 window.editorHighlight={attach};
})();
