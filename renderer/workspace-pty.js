'use strict';
(() => {
 const $ = id => document.getElementById(id);
 const terminals = new Map();
 let context, subscribed = false, observer;
 const current = () => context?.getSession?.() || '';
 const safeError = error => String(error?.message || error || '未知错误').slice(0, 500);

 function refresh() {
  if (!context) return;
  const sessionId = current(), entry = terminals.get(sessionId);
  const start = $('workspace-pty-start'), stop = $('workspace-pty-stop');
  start.dataset.sessionId = sessionId;
  stop.dataset.sessionId = sessionId;
  stop.dataset.terminalId = entry?.id || '';
  start.disabled = !sessionId || !subscribed || !!entry;
  stop.disabled = !entry || entry.exited || entry.stopping;
  $('workspace-pty-status').textContent = !subscribed ? '终端接口不可用' : !sessionId ? '请先选择会话' : entry?.status || '等待启动终端';
  for (const [id, item] of terminals) item.host.hidden = id !== sessionId;
  if (entry && !entry.exited && !entry.host.hidden) requestAnimationFrame(() => fit(entry));
 }
 function report(entry, error) {
  entry.status = safeError(error);
  if (entry.sessionId === current()) refresh();
 }
 function fit(entry) {
  if (entry.exited || entry.host.hidden || !entry.host.isConnected) return;
  try {
   entry.fit.fit();
   const cols = entry.terminal.cols, rows = entry.terminal.rows;
   if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return;
   if (entry.cols === cols && entry.rows === rows) return;
   entry.cols = cols; entry.rows = rows;
   Promise.resolve(window.localAI.resizeTerminal({sessionId:entry.sessionId,terminalId:entry.id,cols,rows})).catch(error => report(entry, error));
  } catch (error) { report(entry, error); }
 }
 function create(sessionId, terminalId) {
  if (!window.Terminal || !window.FitAddon?.FitAddon) throw new Error('交互终端组件不可用');
  const host = document.createElement('div');
  host.className = 'workspace-pty-screen';
  host.hidden = sessionId !== current();
  $('workspace-pty-screens').append(host);
  const terminal = new window.Terminal({scrollback: 3000, convertEol:false, disableStdin:false});
  const fitAddon = new window.FitAddon.FitAddon();
  const entry = {sessionId,id:terminalId,host,terminal,fit:fitAddon,status:'终端运行中',exited:false,stopping:false};
  try {
   terminal.loadAddon(fitAddon);
   // Never let terminal output access the clipboard or install clickable hyperlinks.
   terminal.parser.registerOscHandler(52, () => true);
   terminal.parser.registerOscHandler(8, () => true);
   terminal.open(host);
   terminals.set(sessionId, entry);
   return entry;
  } catch (error) { terminal.dispose(); host.remove(); throw error; }
 }
 function eventHandler(event) {
  if (!event || typeof event.sessionId !== 'string') return;
  if(event.type==='start-failed'){if(event.sessionId===current())$('workspace-pty-status').textContent='启动失败：'+safeError(event.message);return;}
  if(typeof event.terminalId !== 'string')return;
  let entry = terminals.get(event.sessionId);
  if (event.type === 'started') {
   if (entry && entry.id !== event.terminalId) return;
   if (!entry) try { entry = create(event.sessionId,event.terminalId); } catch (error) { $('workspace-pty-status').textContent = safeError(error); return; }
  } else if (!entry || entry.id !== event.terminalId) return;
  if (event.type === 'copy-selection' && !entry.exited) {
   const selection = entry.terminal.getSelection();
   if (selection) {
    try { Promise.resolve(navigator.clipboard.writeText(selection)).catch(error => report(entry, '复制失败：' + safeError(error))); }
    catch (error) { report(entry, '复制失败：' + safeError(error)); }
   }
  }
  else if (event.type === 'data' && typeof event.text === 'string' && !entry.exited) entry.terminal.write(event.text);
  else if (event.type === 'input-disabled') entry.status = '切换会话后输入已禁用，请关闭后重新启动';
  else if (event.type === 'error') entry.status = '终端错误：' + safeError(event.message);
  else if (event.type === 'stop-failed') { entry.stopping = false; entry.status = safeError(event.message); }
  else if (event.type === 'stopping') { entry.stopping = true; entry.status = '正在关闭终端'; }
  else if (event.type === 'exit') { entry.exited = true; entry.stopping = false; entry.status = `终端已结束${Number.isInteger(event.exitCode) ? '，退出码 ' + event.exitCode : ''}`; }
  refresh();
 }
 function dispose(sessionId) {
  const entry = terminals.get(sessionId);
  if (!entry || !entry.exited) return false;
  entry.terminal.dispose(); entry.host.remove(); terminals.delete(sessionId); refresh(); return true;
 }
 function init(options) {
  context = options;
  if (!subscribed && typeof window.localAI?.onTerminalEvent === 'function') { window.localAI.onTerminalEvent(eventHandler); subscribed = true; }
  if (!observer && typeof ResizeObserver === 'function') { observer = new ResizeObserver(() => { const entry = terminals.get(current()); if (entry) fit(entry); }); observer.observe($('workspace-pty-screens')); }
  $('workspace-pty-clear').addEventListener('click', () => { const entry = terminals.get(current()); if (!entry) return; if (entry.exited) dispose(entry.sessionId); else entry.terminal.clear(); });
  refresh();
 }
 window.workspacePty = {init,refresh};
})();
