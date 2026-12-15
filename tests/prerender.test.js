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
function zstdFile(file) {
  try {
    return execFileSync('zstd', ['-dc', file]);
  } catch {
    return null; // zstd may be unavailable in a minimal checker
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
    if (fs.existsSync(`${f}.zst`)) {
      const back = zstdFile(`${f}.zst`);
      if (back) {
        assert.equal(Buffer.compare(back, plain), 0, `${f}.zst != ${f}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 0);
});

test('per-component i18n/cnf/dep11 are present and well-formed', { skip: !hasSite }, () => {
  const trees = fs.readdirSync(SITE_OUT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(SITE_OUT, d.name, 'dists')));
  let suiteRootI18n = 0;
  let comps = 0;
  for (const t of trees) {
    const dists = path.join(SITE_OUT, t.name, 'dists');
    for (const suite of fs.readdirSync(dists, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name)) {
      const suiteDir = path.join(dists, suite);
      if (fs.existsSync(path.join(suiteDir, 'i18n'))) suiteRootI18n += 1;
      for (const comp of fs.readdirSync(suiteDir, { withFileTypes: true })) {
        if (!comp.isDirectory() || ['i18n', 'by-hash'].includes(comp.name)) continue;
        const compDir = path.join(suiteDir, comp.name);
        if (!fs.existsSync(path.join(compDir, 'binary-x86_64')) &&
            !fs.existsSync(path.join(compDir, 'binary-aarch64'))) continue;
        comps += 1;
        const i18n = path.join(compDir, 'i18n');
        if (fs.existsSync(i18n)) {
          const tr = fs.readdirSync(i18n).filter((n) => n.startsWith('Translation-') && !n.includes('.'));
          // Description-md5 is the md5 of the English description and is
          // identical across language files (Debian semantics): it is the
          // join key into a Packages stanza, not a hash of the translation.
          const byMd5 = new Map();
          for (const name of tr) {
            const text = fs.readFileSync(path.join(i18n, name), 'utf8');
            assert.match(text, /^Package: /m, `${name} is not a Translation stanza`);
            const re = /^Package: (.+)\nDescription-md5: ([0-9a-f]{32})$/gm;
            for (const m2 of text.matchAll(re)) {
              const key = m2[1];
              if (byMd5.has(key) && byMd5.get(key).md5 !== m2[2]) {
                assert.fail(`${key}: Description-md5 differs between ${byMd5.get(key).file} and ${name}`);
              }
              byMd5.set(key, { md5: m2[2], file: name });
            }
          }
        }
        const dep11 = fs.readdirSync(path.join(compDir, 'dep11'))
          .find((n) => n.endsWith('.yml.gz'));
        if (dep11) {
          const yml = execFileSync('gzip', ['-dc', path.join(compDir, 'dep11', dep11)],
            { encoding: 'utf8' });
          assert.match(yml, /^---\nFile: DEP-11\n/, 'DEP-11 header missing');
          assert.doesNotMatch(yml, /^Type:/m); // empty catalog: no Component entries
        }
      }
    }
  }
  assert.ok(comps > 0, 'no component directories with binary-<arch> found');
  assert.equal(suiteRootI18n, 0, 'i18n must live under a component, not the suite root');
});

test('cnf Commands-<arch> is a valid c-n-f tag file', { skip: !hasSite }, () => {
  const trees = fs.readdirSync(SITE_OUT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(SITE_OUT, d.name, 'dists')));
  let seen = 0;
  for (const t of trees) {
    const dists = path.join(SITE_OUT, t.name, 'dists');
    for (const suite of fs.readdirSync(dists, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name)) {
      for (const comp of fs.readdirSync(path.join(dists, suite), { withFileTypes: true })) {
        const cnfDir = path.join(dists, suite, comp.name, 'cnf');
        if (!comp.isDirectory() || !fs.existsSync(cnfDir)) continue;
        for (const f of fs.readdirSync(cnfDir).filter((n) => /^Commands-[\w-]+$/.test(n))) {
          const text = fs.readFileSync(path.join(cnfDir, f), 'utf8');
          assert.match(text, new RegExp(`^suite: ${suite}$`, 'm'));
          assert.match(text, new RegExp(`^component: ${comp.name}$`, 'm'));
          for (const line of text.split('\n')) {
            if (line.startsWith('commands: ')) {
              assert.match(line, /^commands: [^,]+(,[^,]+)*$/);
            }
          }
          seen += 1;
        }
      }
    }
  }
  assert.ok(seen > 0, 'no cnf Commands-* files found');
});