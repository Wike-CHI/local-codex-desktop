'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { electronPath, maxPythonPath, runtimeRoot } = require('./runtime-paths.cjs');
const { verify } = require('./install-marker.cjs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const cli = process.argv[2] === '--max-agent';
const binary = cli ? maxPythonPath(root) : electronPath(root);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let fd, lock;
function release() {
  if (fd === undefined) return;
  fs.closeSync(fd); fd = undefined;
  try { fs.unlinkSync(lock); }
  catch { console.error('无法清除启动锁；请确认应用已退出后检查并手动删除 setup.lock。'); }
}
try {
  const runtime = runtimeRoot(root);
  fs.mkdirSync(runtime, { recursive: true });
  lock = path.join(runtime, 'setup.lock');
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch { throw new Error('安装或启动正在进行，或上次中断留下 setup.lock；请确认没有安装或应用正在运行后检查该文件。'); }
  if (!fs.existsSync(path.join(root, 'node_modules')) || !fs.existsSync(binary) || !fs.existsSync(maxPythonPath(root)) || !verify(root)) {
    throw new Error('运行环境未安装完整；请使用全新检出目录运行 setup.ps1。');
  }
  const args = cli ? ['-m', 'max_agent.cli.main', ...process.argv.slice(3)] : [root];
  const child = spawn(binary, args, { stdio: 'inherit', env });
  // Once the process exists, setup's fresh-install check prevents in-place
  // changes. The shared lock closes the race with an installation in flight.
  child.once('spawn', release);
  child.once('error', error => { release(); console.error(`启动失败：${error.message}`); process.exitCode = 1; });
  child.once('exit', (code, signal) => { process.exitCode = signal ? 1 : (code ?? 1); });
} catch (error) {
  release();
  console.error(error.message);
  process.exitCode = 1;
}
