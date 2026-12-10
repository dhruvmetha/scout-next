import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

test('production initial JavaScript is under 250 KB gzip', () => {
  const dir = '.tmp/w45-budget';
  const manifest = JSON.parse(readFileSync(join(dir, '.vite/manifest.json'), 'utf8'));
  assert.equal(manifest['index.html']?.isEntry, true);
  const pending = ['index.html'];
  const visited = new Set();
  const files = new Set();
  while (pending.length) {
    const key = pending.pop();
    if (visited.has(key)) continue;
    visited.add(key);
    const record = manifest[key];
    assert.ok(record?.file, `Missing manifest entry ${key}`);
    if (/\.m?js$/.test(record.file)) files.add(record.file);
    pending.push(...(record.imports ?? []));
  }
  assert.ok(files.has(manifest['index.html'].file));
  let totalBytes = 0;
  for (const file of files) {
    const bytes = gzipSync(readFileSync(join(dir, file))).byteLength;
    console.log(file, bytes);
    totalBytes += bytes;
  }
  console.log('Initial JavaScript, gzip bytes', totalBytes);
  assert.ok(totalBytes > 0 && totalBytes < 250_000, String(totalBytes));
});
