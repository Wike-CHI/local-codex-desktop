'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {setImmediate: yieldToEventLoop} = require('node:timers/promises');

const DEFAULT_EXCLUDED = new Set(['.git', 'node_modules', '.hg', '.svn']);
const LIMITS = Object.freeze({maxResults: 200, maxEntries: 10000, maxFileBytes: 512 * 1024, maxTotalBytes: 32 * 1024 * 1024, maxQueryLength: 256});

function abortIfNeeded(signal) {
  if (signal?.aborted) {
    const error = new Error('搜索已取消');
    error.name = 'AbortError';
    throw error;
  }
}
function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function sameFile(a, b) { return a.dev === b.dev && a.ino === b.ino; }

/** Local-only literal search. Paths are relative to the selected workspace. */
async function searchWorkspace(root, query, {signal, caseSensitive = false} = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('工作区路径无效');
  if (typeof query !== 'string' || !query.length || query.length > LIMITS.maxQueryLength || /[\r\n\0]/.test(query)) throw new Error('搜索关键词无效');
  if (typeof caseSensitive !== 'boolean') throw new Error('搜索选项无效');
  abortIfNeeded(signal);
  const workspace = await fs.promises.realpath(root);
  if (!(await fs.promises.stat(workspace)).isDirectory()) throw new Error('工作区不是目录');
  // Match against the original text so case folding cannot shift UTF-16 columns.
  const needle = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'gu' : 'giu');
  const result = {matches: [], truncated: false, entriesVisited: 0, bytesRead: 0, skipped: {binary: 0, oversized: 0, excludedDirectories: 0, inaccessible: 0, changed: 0}};
  const queue = [workspace];
  while (queue.length && !result.truncated) {
    abortIfNeeded(signal);
    const directory = queue.pop();
    let handle;
    try {
      const resolved = await fs.promises.realpath(directory);
      const info = await fs.promises.lstat(directory);
      if (info.isSymbolicLink() || resolved !== directory || !inside(workspace, resolved)) { result.skipped.changed++; continue; }
      handle = await fs.promises.opendir(directory);
      for await (const entry of handle) {
        abortIfNeeded(signal);
        if (++result.entriesVisited > LIMITS.maxEntries) { result.truncated = true; break; }
        if (result.entriesVisited % 64 === 0) await yieldToEventLoop();
        const candidate = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (DEFAULT_EXCLUDED.has(entry.name.toLowerCase())) result.skipped.excludedDirectories++;
          else queue.push(candidate);
          continue;
        }
        if (!entry.isFile()) continue;
        let file;
        try {
          const before = await fs.promises.lstat(candidate);
          if (!before.isFile() || before.isSymbolicLink() || !inside(workspace, await fs.promises.realpath(candidate))) { result.skipped.changed++; continue; }
          if (before.size > LIMITS.maxFileBytes) { result.skipped.oversized++; continue; }
          if (result.bytesRead + before.size > LIMITS.maxTotalBytes) { result.truncated = true; break; }
          const flags = fs.constants.O_RDONLY | (process.platform === 'win32' ? 0 : (fs.constants.O_NOFOLLOW || 0));
          file = await fs.promises.open(candidate, flags);
          const opened = await file.stat();
          if (!opened.isFile() || !sameFile(before, opened) || opened.size > LIMITS.maxFileBytes) { result.skipped.changed++; continue; }
          // A file may grow after stat; never allocate/read its unbounded contents.
          const buffer = Buffer.allocUnsafe(Math.min(opened.size + 1, LIMITS.maxFileBytes + 1));
          let length = 0;
          while (length < buffer.length) {
            const chunk = await file.read(buffer, length, buffer.length - length, length);
            if (!chunk.bytesRead) break;
            length += chunk.bytesRead;
          }
          if (length !== opened.size) { result.skipped.changed++; continue; }
          const bytes = buffer.subarray(0, length);
          result.bytesRead += bytes.length;
          abortIfNeeded(signal);
          const after = await fs.promises.lstat(candidate);
          const readStat = await file.stat();
          if (!sameFile(opened, after) || !sameFile(opened, readStat) || after.size !== opened.size || readStat.size !== opened.size || after.mtimeMs !== opened.mtimeMs || readStat.mtimeMs !== opened.mtimeMs || after.isSymbolicLink() || !inside(workspace, await fs.promises.realpath(candidate))) { result.skipped.changed++; continue; }
          if (bytes.includes(0)) { result.skipped.binary++; continue; }
          let text;
          try { text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
          catch { result.skipped.binary++; continue; }
          const revision = crypto.createHash('sha256').update(bytes).digest('hex');
          const lines = text.split(/\r\n|\r|\n/);
          for (let index = 0; index < lines.length; index++) {
            if (index % 1024 === 0) { abortIfNeeded(signal); if (index) await yieldToEventLoop(); }
            const line = lines[index];
            needle.lastIndex = 0;
            for (const match of line.matchAll(needle)) {
              const pos = match.index;
              const start = Math.max(0, pos - 100);
              const column = pos + 1 - (index === 0 && line.startsWith('\ufeff') && pos > 0 ? 1 : 0);
              result.matches.push({path: path.relative(workspace, candidate), line: index + 1, column, editorColumn: pos + 1, preview: line.slice(start, Math.min(line.length, pos + match[0].length + 100)), previewOffset: start, revision});
              if (result.matches.length >= LIMITS.maxResults) { result.truncated = true; break; }
            }
            if (result.truncated) break;
          }
          if (result.truncated) break;
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          result.skipped.inaccessible++;
        } finally { await file?.close(); }
      }
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      result.skipped.inaccessible++;
    }
  }
  return result;
}

module.exports = {searchWorkspace, LIMITS};
