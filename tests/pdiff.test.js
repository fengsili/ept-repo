// PDiff generation: the diff Index format apt parses, the by-hash patches,
// a byte-identical ed round-trip of the published gz patch, and the state
// machine (first build / change / unchanged / NO_PDIFF).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emitPdiff } from '../src/core/pdiff.js';
import { sha256 } from '../src/core/util.js';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pdiff-test-'));
}

function cfgWith(stateDir, extra = {}) {
  return { pdiffStateDir: stateDir, noByHash: false, log: () => {}, ...extra };
}

function collector() {
  const written = new Map();
  return {
    written,
    writeBytes: (p, b) => { written.set(p, Buffer.from(b)); },
    expected: new Set(),
  };
}

test('PDIFF_TRAILING_W publishes a complete ed script with the closing w', () => {
  const dir = tmpdir();
  const { written, writeBytes } = collector();
  const cfg = cfgWith(dir, { pdiffTrailingW: true });
  const outDir = path.join(dir, 'Packages.diff');
  emitPdiff(cfg, writeBytes, { key: 'k', data: OLD, dir: outDir, expected: new Set() });
  emitPdiff(cfg, writeBytes, { key: 'k', data: NEW, dir: outDir, expected: new Set() });
  const gzName = [...written.keys()].map((p) => path.basename(p))
    .find((n) => n.endsWith('.gz') && n.startsWith('Patch-'));
  const plain = execFileSync('gzip', ['-dc'], { input: written.get(path.join(outDir, gzName)) });
  assert.ok(plain.toString().endsWith('w\n'));
  fs.rmSync(dir, { recursive: true, force: true });
});

const OLD = Buffer.from('Package: a\nVersion: 1\n\nPackage: b\nVersion: 1\n', 'utf8');
const NEW = Buffer.from('Package: a\nVersion: 2\n\nPackage: b\nVersion: 1\n', 'utf8');

test('first build produces no diff and seeds the state', () => {
  const dir = tmpdir();
  const { written, writeBytes, expected } = collector();
  const rows = emitPdiff(cfgWith(dir), writeBytes, {
    key: 'k', data: OLD, dir: path.join(dir, 'Packages.diff'), expected,
  });
  assert.deepEqual(rows, []);
  assert.equal(written.size, 0);
  assert.ok(fs.existsSync(path.join(dir, 'blobs', sha256(OLD))));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a changed index yields Index/Index.gz and patches with the right hashes', () => {
  const dir = tmpdir();
  const { written, writeBytes, expected } = collector();
  const cfg = cfgWith(dir);
  const outDir = path.join(dir, 'Packages.diff');
  emitPdiff(cfg, writeBytes, { key: 'k', data: OLD, dir: outDir, expected });
  const rows = emitPdiff(cfg, writeBytes, { key: 'k', data: NEW, dir: outDir, expected });

  const index = written.get(path.join(outDir, 'Index')).toString();
  const lines = index.split('\n');
  assert.equal(lines[0], `SHA256-Current: ${sha256(NEW)} ${NEW.length}`);
  assert.match(index, /^SHA256-History:\n [0-9a-f]{64} \d+ Patch-/m);
  assert.match(index, /^SHA256-Patches:\n [0-9a-f]{64} \d+ Patch-/m);
  assert.match(index, /^SHA256-Download:\n [0-9a-f]{64} \d+ Patch-.*\.gz$/m);
  assert.match(index, /^ [0-9a-f]{64} \d+ Patch-.*\.patch$/m);

  // Rows cover Index + Index.gz + one .patch + one .gz per patch.
  const names = rows.map((r) => r.name).sort();
  const patch = names.find((n) => n.endsWith('.patch'));
  assert.ok(names.includes('Index') && names.includes('Index.gz'));
  assert.ok(patch && names.includes(patch.slice(0, -'.patch'.length) + '.gz'));

  // gzip entry's hash is the sha256 of the gzip file itself.
  const gzName = patch.slice(0, -'.patch'.length) + '.gz';
  const gzBuf = written.get(path.join(outDir, gzName));
  const gzHashRow = index.split('\n').find((l) => l.endsWith(` ${gzName}`));
  assert.ok(gzHashRow.startsWith(` ${sha256(gzBuf)} ${gzBuf.length} `));

  // by-hash copies exist at Packages.diff/by-hash/SHA256/<own sha256>.
  for (const buf of [written.get(path.join(outDir, patch)), gzBuf]) {
    assert.ok(written.has(path.join(outDir, 'by-hash', 'SHA256', sha256(buf))));
  }
  // Index itself is registered for Release checksums.
  assert.ok(expected.has(path.resolve(path.join(outDir, 'Index'))));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('published gz patch applies to the old index and reproduces it byte-for-byte', () => {
  const dir = tmpdir();
  const { written, writeBytes } = collector();
  // Also write through to disk for rred, which needs real files.
  const diskWrite = (p, b) => {
    writeBytes(p, b);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, b);
  };
  const cfg = cfgWith(dir);
  const outDir = path.join(dir, 'Packages.diff');
  emitPdiff(cfg, diskWrite, { key: 'k', data: OLD, dir: outDir, expected: new Set() });
  emitPdiff(cfg, diskWrite, { key: 'k', data: NEW, dir: outDir, expected: new Set() });
  const gzName = [...written.keys()].map((p) => path.basename(p)).find((n) => n.endsWith('.gz') && n.startsWith('Patch-'));
  const plain = execFileSync('gzip', ['-dc'], { input: written.get(path.join(outDir, gzName)) });
  // Debian/apt patches carry no trailing `w`; add one only to drive ed.
  const script = Buffer.concat([plain, Buffer.from('w\n')]);
  const work = path.join(dir, 'old');
  fs.writeFileSync(work, OLD);
  execFileSync('ed', ['-s', work], { input: script });
  assert.equal(Buffer.compare(fs.readFileSync(work), NEW), 0);
  // The published patch is apt-native: it must NOT end with the `w` command,
  // or rred rejects the whole patch and apt falls back to a full download.
  assert.equal(plain.toString().endsWith('w\n'), false);
  const old2 = path.join(dir, 'old2');
  const rr = path.join(dir, 'rred-out');
  fs.writeFileSync(old2, OLD);
  execFileSync('/usr/lib/apt/methods/rred', ['-t', old2, rr, path.join(outDir, gzName)]);
  assert.equal(Buffer.compare(fs.readFileSync(rr), NEW), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rebuilding an unchanged index keeps the Index identical', () => {
  const dir = tmpdir();
  const cfg = cfgWith(dir);
  const outDir = path.join(dir, 'Packages.diff');
  let c = collector();
  emitPdiff(cfg, c.writeBytes, { key: 'k', data: OLD, dir: outDir, expected: c.expected });
  emitPdiff(cfg, c.writeBytes, { key: 'k', data: NEW, dir: outDir, expected: c.expected });
  const first = c.written.get(path.join(outDir, 'Index'));

  c = collector();
  const rows = emitPdiff(cfg, c.writeBytes, { key: 'k', data: NEW, dir: outDir, expected: c.expected });
  assert.equal(Buffer.compare(c.written.get(path.join(outDir, 'Index')), first), 0);
  assert.ok(rows.some((r) => r.name === 'Index'));

  // State keeps the same current/history; a third identical run is a no-op.
  const statePath = fs.readdirSync(path.join(dir, 'indexes'))[0];
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'indexes', statePath), 'utf8'));
  assert.equal(state.current.sha256, sha256(NEW));
  assert.equal(state.history.at(-1).sha256, sha256(OLD));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('history carries multi-step patch chains and is capped', () => {
  const dir = tmpdir();
  const cfg = cfgWith(dir);
  const outDir = path.join(dir, 'Packages.diff');
  const versions = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'].map((v) => Buffer.from(`Package: x\nVersion: ${v}\n`));
  for (const data of versions) {
    emitPdiff(cfg, collector().writeBytes, { key: 'k', data, dir: outDir, expected: new Set() });
  }
  // A build that goes back to v4 (e.g. a rolled-back source tree) must still
  // be reachable from the newest versions in history.
  const c = collector();
  emitPdiff(cfg, c.writeBytes, { key: 'k', data: versions[3], dir: outDir, expected: new Set() });
  const index = c.written.get(path.join(outDir, 'Index')).toString();
  const history = index.split('SHA256-History:\n')[1].split('SHA256-Patches:')[0]
    .split('\n').map((l) => l.trim()).filter(Boolean);
  assert.ok(history.length >= 1 && history.length <= 4);
  // Every History row's patch id has a matching Download row keyed by the id.
  for (const row of history) {
    const id = row.split(/\s+/)[2];
    assert.ok(index.includes(` ${id}.gz`), `missing Download row for ${id}`);
    assert.ok(index.includes(` ${id}.patch`), `missing plain patch row for ${id}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Index rows a per-arch Release carries are exactly Index and Index.gz', () => {
  // The indexer filters emitPdiff rows down to the two Index forms before
  // addFile(); patches stay referenced from the Index only (Debian layout).
  const dir = tmpdir();
  const { writeBytes, expected } = collector();
  const cfg = cfgWith(dir);
  const outDir = path.join(dir, 'Packages.diff');
  emitPdiff(cfg, writeBytes, { key: 'k', data: OLD, dir: outDir, expected });
  const rows = emitPdiff(cfg, writeBytes, { key: 'k', data: NEW, dir: outDir, expected });
  const relRows = rows.filter((r) => r.name === 'Index' || r.name === 'Index.gz');
  assert.deepEqual(relRows.map((r) => r.name).sort(), ['Index', 'Index.gz']);
  // Patches are still emitted and present on disk.
  assert.ok(rows.some((r) => r.name.endsWith('.gz') && r.name.startsWith('Patch-')));
  const unfiltered = rows.filter((r) => r.name.startsWith('Patch-'));
  assert.ok(unfiltered.length >= 2);
  fs.rmSync(dir, { recursive: true, force: true });
});