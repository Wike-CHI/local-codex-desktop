'use strict';
const path = require('node:path');
const crypto = require('node:crypto');

function checkoutRoot() { return path.resolve(__dirname, '..'); }
function runtimeRoot(root = checkoutRoot(), localAppData = process.env.LOCALAPPDATA) {
  if (!localAppData) throw new Error('LOCALAPPDATA is required for the Python runtime');
  const normalized = path.resolve(root).replace(/[\\/]+$/, '').toLowerCase();
  const id = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 20);
  return path.join(localAppData, 'LocalCodexDesktopOpenSource', 'runtimes', id);
}
function maxPythonPath(root = checkoutRoot(), localAppData) { return path.join(runtimeRoot(root, localAppData), 'max-agent-venv', 'Scripts', 'python.exe'); }
function electronPath(root = checkoutRoot(), localAppData) { return path.join(runtimeRoot(root, localAppData), 'electron-45.4.1', 'electron.exe'); }
module.exports = { checkoutRoot, runtimeRoot, maxPythonPath, electronPath };
