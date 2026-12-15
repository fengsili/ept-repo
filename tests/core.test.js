// Core smoke tests: config parsing, Python-compatible JSON, gzip/xz index
// siblings carry identical bytes, and the site-data snapshot shape.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { parseArgs } from '../src/core/config.js';
import { groupPackages, listEntries, walkTree } from '../src/core/emit.js';
import { gzip, makeEmitter, xz, zstd } from '../src/core/indexer.js';
import { entryDict, filesFor } from '../src/core/packages.js';
import { pyJsonText } from '../src/core/util.js';

test('parseArgs understands the CLI flags', () => {
  const a = parseArgs(['src', 'out', '--split-arch', '--incremental']);
  assert.equal(a.split, true);
  assert.equal(a.incremental, true);
  assert.equal(a.layout, 'split');
  const b = parseArgs(['src', 'out', '--layout=flat']);
  assert.equal(b.split, false);
  assert.equal(b.layout, 'flat');
  assert.throws(() => parseArgs(['src']), /usage/);
  assert.throws(() => parseArgs(['src', 'out', '--layout=bogus']), /layout/);
  assert.throws(() => parseArgs(['src', 'out', '--nope']), /unknown option/);
});

test('pyJsonText matches Python json.dumps(indent=2) escape rules', () => {
  const obj = { a: 1, s: '你好 é', nested: [true, null, 'x'], empty: {} };
  const txt = pyJsonText(obj);
  assert.match(txt, /\\u4f60\\u597d/); // ensure_ascii escapes CJK
  assert.match(txt, /\\u00e9/);
  assert.match(txt, /\n  "a": 1,/);
  assert.ok(txt.endsWith('}\n'));
  // round-trips back to the same object
  assert.deepEqual(JSON.parse(txt), obj);
});

test('gzip carries mtime=0 and OS=Unix', () => {
  const g = gzip(Buffer.from('hello'));
  assert.equal(g.readUInt32LE(4), 0);
  assert.equal(g[9], 3);
  const z = zlibGunzip(g);
  assert.equal(z.toString(), 'hello');
});

function zlibGunzip(buf) {
  return execFileSync('gzip', ['-dc'], { input: buf });
}

test('xz compresses and decompresses to the same bytes', () => {
  const data = Buffer.from('package index body\n'.repeat(50));
  const x = xz(data);
  const back = execFileSync('xz', ['-dc'], { input: x });
  assert.equal(Buffer.compare(back, data), 0);
});

test('zstd compresses and decompresses to the same bytes', () => {
  const data = Buffer.from('package index body\n'.repeat(50));
  const z = zstd(data);
  assert.equal(z.subarray(0, 4).toString('hex'), '28b52ffd'); // Zstandard magic
  const back = execFileSync('zstd', ['-dc'], { input: z });
  assert.equal(Buffer.compare(back, data), 0);
});

test('emitIndex writes .gz/.xz/.zst siblings carrying the plain bytes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-'));
  const written = new Map();
  const cfg = { noXz: false, noZst: false, log: () => {} };
  const emit = makeEmitter(cfg, (p, b) => written.set(p, b));
  const data = Buffer.from('Package: x\nVersion: 1\n\n', 'utf8');
  const rows = emit(path.join(dir, 'Packages'), data);
  assert.deepEqual(rows.map((r) => r.name), ['Packages', 'Packages.gz', 'Packages.xz', 'Packages.zst']);
  const plain = written.get(path.join(dir, 'Packages'));
  for (const suffix of ['.gz', '.xz', '.zst']) {
    const buf = written.get(path.join(dir, 'Packages') + suffix);
    assert.ok(buf && buf.length, `${suffix} was written`);
    const back = suffix === '.gz'
      ? execFileSync('gzip', ['-dc'], { input: buf })
      : suffix === '.xz'
        ? execFileSync('xz', ['-dc'], { input: buf })
        : execFileSync('zstd', ['-dc'], { input: buf });
    assert.equal(Buffer.compare(back, plain), 0, `${suffix} does not decompress to the plain file`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('emitIndex honours NO_ZST / NO_XZ', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-'));
  const written = new Map();
  const cfg = { noXz: true, noZst: true, log: () => {} };
  const emit = makeEmitter(cfg, (p, b) => written.set(p, b));
  const rows = emit(path.join(dir, 'Packages'), Buffer.from('x\n'));
  assert.deepEqual(rows.map((r) => r.name), ['Packages', 'Packages.gz']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('entryDict derives a stable index entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-'));
  const eop = path.join(dir, 'x_1.0_x86_64.eop');
  fs.writeFileSync(eop, 'payload');
  const p = {
    name: 'x', ver: '1.0', decl: 'any', component: 'main',
    man: { description: 'desc', depends: ['y>=2'], homepage: 'h' },
  };
  const e = entryDict(p, eop, 'x86_64', 12, '/eworkos', 'https://example.test');
  assert.equal(e.architecture, 'x86_64');
  assert.equal(e.url, 'https://example.test/eworkos/pool/main/x/x/x_1.0_x86_64.eop');
  assert.deepEqual(e.depends, ['y>=2']);
  assert.equal(e.size, 7);
  assert.match(e.sha256, /^[0-9a-f]{64}$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('filesFor honours per-arch overrides', () => {
  const p = { man: { files: ['a'], 'files-x86_64': ['b'] } };
  assert.deepEqual(filesFor(p, 'x86_64'), ['b']);
  assert.deepEqual(filesFor(p, 'aarch64'), ['a']);
  assert.deepEqual(filesFor(p, 'all'), ['a']);
});

test('walkTree enumerates dirs and routes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-'));
  fs.mkdirSync(path.join(root, 'dists', 'stable'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dists', 'stable', 'Release'), 'x');
  fs.writeFileSync(path.join(root, 'index.html'), 'x');
  const { dirs, routes } = walkTree(root, 'eworkos');
  assert.ok(dirs[''] !== undefined);
  assert.ok(dirs.dists !== undefined);
  assert.ok(dirs['dists/stable'] !== undefined);
  assert.deepEqual(routes.sort(), ['/eworkos/', '/eworkos/dists/', '/eworkos/dists/stable/']);
  // index.html is omitted from the listing
  assert.ok(!listEntries(root).some((e) => e.name === 'index.html'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('groupPackages folds per-arch rows into one display row', () => {
  const rows = groupPackages([
    { name: 'lua', version: '5.4.7', architecture: 'x86_64', channel: 'stable',
      component: 'main', size: 100, sha256: 'aa' },
    { name: 'lua', version: '5.4.7', architecture: 'aarch64', channel: 'stable',
      component: 'main', size: 200, sha256: 'bb' },
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].arches.sort(), ['aarch64', 'x86_64']);
  assert.deepEqual(rows[0].sizes.sort((a, b) => a - b), [100, 200]);
});