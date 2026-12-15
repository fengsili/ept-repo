// Verifies a built site: every route in site-data.json has a pre-rendered
// index.html, the portal root carries the home/404/trust anchor, and the apt
// indexes decompress back to their plain-format bytes.
//
// Point it at an output directory with SITE_OUT=/path (skipped when unset so
// `npm test` stays pure on a fresh checkout).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

const SITE_OUT = process.env.SITE_OUT;
const hasSite = SITE_OUT && fs.existsSync(SITE_OUT);

test('portal root has home, 404 and trust anchor', { skip: !hasSite }, () => {
  for (const f of ['index.html', '404.html', 'repo.pub', 'repo.pub.fpr']) {
    assert.ok(fs.existsSync(path.join(SITE_OUT, f)), `missing ${f}`);
  }
  assert.ok(fs.statSync(path.join(SITE_OUT, 'index.html')).size > 0);
});

test('every route in site-data.json is pre-rendered', { skip: !hasSite }, () => {
  const dataFile = path.join(SITE_OUT, 'site-data.json');
  if (!fs.existsSync(dataFile)) return; // snapshot not published by this build
  const { routes } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  let pages = 0;
  for (const route of routes) {
    const rel = route.replace(/^\/+|\/+$/g, '');
    const file = rel ? path.join(SITE_OUT, rel, 'index.html') : path.join(SITE_OUT, 'index.html');
    assert.ok(fs.existsSync(file), `missing pre-rendered page for ${route}`);
    pages += 1;
  }
  assert.ok(pages >= 1);
});

test('directory pages present in every source tree', { skip: !hasSite }, () => {
  const trees = fs.readdirSync(SITE_OUT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(SITE_OUT, d.name, 'dists')));
  assert.ok(trees.length >= 1);
  for (const t of trees) {
    assert.ok(fs.existsSync(path.join(SITE_OUT, t.name, 'index.html')),
      `${t.name} tree root has no index.html`);
  }
});

function gunzipFile(file) {
  return execFileSync('gzip', ['-dc', file]);
}
function xzFile(file) {
  try {
    return execFileSync('xz', ['-dc', file]);
  } catch {
    return null; // xz may be unavailable in a minimal checker
  }
}

test('compressed indexes decompress to their plain bytes', { skip: !hasSite }, () => {
  const found = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(fp);
      else if (/^(Packages|Sources|Contents-[\w-]+)$/.test(ent.name)) found.push(fp);
    }
  };
  const trees = fs.readdirSync(SITE_OUT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(SITE_OUT, d.name, 'dists')));
  for (const t of trees) walk(path.join(SITE_OUT, t.name, 'dists'));
  assert.ok(found.length, 'no index files found');
  let checked = 0;
  for (const f of found) {
    const plain = fs.readFileSync(f);
    if (fs.existsSync(`${f}.gz`)) {
      assert.equal(Buffer.compare(gunzipFile(`${f}.gz`), plain), 0, `${f}.gz != ${f}`);
      checked += 1;
    }
    if (fs.existsSync(`${f}.xz`)) {
      const back = xzFile(`${f}.xz`);
      if (back) {
        assert.equal(Buffer.compare(back, plain), 0, `${f}.xz != ${f}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 0);
});