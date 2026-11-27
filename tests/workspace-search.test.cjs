'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {readFile} = require('../src/workspace-editor.cjs');
const {searchWorkspace, LIMITS} = require('../src/workspace-search.cjs');

test('literal local search returns relative locations and ignores binary and dependency directories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-search-'));
  try {
    fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'src', 'one.js'), 'first\n  Hello world\nhello again');
    fs.writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'hello');
    fs.writeFileSync(path.join(root, 'data.bin'), Buffer.from([0, 104, 101, 108, 108, 111]));
    const result = await searchWorkspace(root, 'hello');
    assert.deepEqual(result.matches.map(x => [x.path, x.line, x.column]), [[path.join('src','one.js'), 2, 3], [path.join('src','one.js'), 3, 1]]);
    assert.equal(result.skipped.binary, 1);
    assert.equal(result.skipped.excludedDirectories, 1);
    assert.equal(result.truncated, false);
    assert.equal((await searchWorkspace(root, 'Hello', {caseSensitive:true})).matches.length, 1);
    assert.equal((await searchWorkspace(root, '.*')).matches.length, 0);
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('BOM and CRLF search coordinates and revisions match editor content', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-search-bom-'));
  try {
    const file = path.join(root, 'bom.txt');
    fs.writeFileSync(file, '\ufeffabc\r\nabc');
    const matches = (await searchWorkspace(root, 'abc')).matches;
    const opened = readFile(file);
    assert.deepEqual(matches.map(x => [x.line, x.column, x.editorColumn]), [[1, 1, 2], [2, 1, 1]]);
    assert.ok(matches.every(x => x.revision === opened.revision));
    assert.equal(opened.content.slice(matches[0].editorColumn - 1, matches[0].editorColumn + 2), 'abc');
    fs.writeFileSync(file, '\ufeffchanged\r\nabc');
    assert.notEqual(readFile(file).revision, matches[0].revision);
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('search is bounded, rejects invalid queries, honours cancellation and never follows symlinks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-search-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'needle');
    fs.writeFileSync(path.join(root, 'large.txt'), 'needle\n'.repeat(LIMITS.maxResults + 2));
    fs.writeFileSync(path.join(root, 'oversized.txt'), Buffer.alloc(LIMITS.maxFileBytes + 1, 97));
    try { fs.symlinkSync(outside, path.join(root, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (!['EPERM', 'EACCES'].includes(error.code)) throw error; }
    const result = await searchWorkspace(root, 'needle');
    assert.equal(result.matches.length, LIMITS.maxResults);
    assert.equal(result.truncated, true);
    assert.ok(result.matches.every(match => match.path === 'large.txt'));
    await assert.rejects(searchWorkspace(root, '../bad\n'), /关键词/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(searchWorkspace(root, 'needle', {signal:controller.signal}), {name:'AbortError'});
  } finally { fs.rmSync(root, {recursive:true, force:true}); fs.rmSync(outside, {recursive:true, force:true}); }
});

test('search reports each non-overlapping match with original text columns and respects the result limit', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-search-matches-'));
  try {
    const file = path.join(root, 'matches.txt');
    fs.writeFileSync(file, 'İ foo FOO foo');
    assert.deepEqual((await searchWorkspace(root, 'foo')).matches.map(x => x.column), [3, 7, 11]);
    assert.deepEqual((await searchWorkspace(root, 'foo', {caseSensitive:true})).matches.map(x => x.column), [3, 11]);
    fs.writeFileSync(file, 'aaaa');
    assert.deepEqual((await searchWorkspace(root, 'aa')).matches.map(x => x.column), [1, 3]);
    fs.writeFileSync(file, 'x '.repeat(LIMITS.maxResults + 1));
    const result = await searchWorkspace(root, 'x');
    assert.equal(result.matches.length, LIMITS.maxResults);
    assert.equal(result.matches.at(-1).column, 2 * LIMITS.maxResults - 1);
    assert.equal(result.truncated, true);
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});
