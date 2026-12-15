// deb822 emitters: relation atoms are canonicalized (apt rejects the compact
// `lua>=5.4` form), long relation lists fold at a space, and Descriptions are
// rendered with deb822 continuation lines.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deb822Desc, deb822Wrap, entryDeb822, normRel, normRelAtom, sourcesDeb822 }
  from '../src/core/deb822.js';

test('normRelAtom canonicalizes compact operators', () => {
  assert.equal(normRelAtom('lua>=5.4'), 'lua (>= 5.4)');
  assert.equal(normRelAtom('foo (=1.2)'), 'foo (= 1.2)');
  assert.equal(normRelAtom('bar'), 'bar');
  assert.equal(normRelAtom('lua>=5.4'), normRelAtom('lua (>= 5.4)')); // idempotent
});

test('normRelAtom preserves :arch and restriction groups', () => {
  assert.equal(normRelAtom('libc6:any>=2.0'), 'libc6:any (>= 2.0)');
  assert.equal(normRelAtom('perl [amd64]'), 'perl [amd64]');
  assert.equal(normRelAtom('libc6>=2.0 [amd64] <!nocheck>'), 'libc6 (>= 2.0) [amd64] <!nocheck>');
});

test('normRel keeps alternatives', () => {
  assert.equal(normRel('a>=1 | b>=2'), 'a (>= 1) | b (>= 2)');
});

test('normRelAtom leaves an unsupported operator untouched', () => {
  assert.equal(normRelAtom('foo!=1.0'), 'foo!=1.0');
});

test('deb822Wrap folds at ", " past the width with one-space indent', () => {
  const value = Array.from({ length: 12 }, (_, i) => `pkg${i}`).join(', ');
  const out = deb822Wrap('Depends', value);
  const lines = out.split('\n');
  assert.ok(lines.length > 1);
  assert.match(lines[0], /^Depends: /);
  for (const ln of lines.slice(1)) assert.match(ln, /^ pkg/);
  // unfolding restores the original value
  const unfolded = lines[0].slice('Depends: '.length) +
    lines.slice(1).map((l) => l.slice(1)).join('');
  assert.equal(unfolded, value);
});

test('deb822Desc renders a folded description with " ." for blank lines', () => {
  const out = deb822Desc('Description', 'synopsis\n\npara');
  assert.equal(out, 'Description: synopsis\n .\n para');
  assert.equal(deb822Desc('Description', ''), 'Description:');
});

test('entryDeb822 produces the canonical field order', () => {
  const e = {
    name: 'hello', version: '1.0.0', architecture: 'all', installed_size: 0,
    maintainer: 'Ewok <dev@ewokos.local>', description: 'sample',
    depends: ['lua>=5.4'], section: 'misc', priority: 'optional',
  };
  const txt = entryDeb822(e, 'pool/contrib/h/hello/hello_1.0.0_all.eop', 3584,
    'sha256hex', 'sha1hex', 'md5hex');
  const fields = txt.trim().split('\n').map((l) => l.split(':')[0]);
  assert.deepEqual(fields, ['Package', 'Version', 'Architecture', 'Installed-Size',
    'Maintainer', 'Depends', 'Description', 'Description-md5', 'Section', 'Priority',
    'Filename', 'Size', 'MD5sum', 'SHA256', 'SHA1']);
  assert.match(txt, /^Depends: lua \(>= 5\.4\)$/m);
  assert.match(txt, /^Filename: pool\/contrib\/h\/hello\/hello_1\.0\.0_all\.eop$/m);
});

test('sourcesDeb822 emits the deb-src stanza', () => {
  const rows = [{
    name: 'lua', version: '5.4.7', architecture: 'any',
    maintainer: 'Ewok <dev@ewokos.local>', build_depends: ['binutils>=2'],
    directory: 'pool/main/l/lua',
    files: [{ name: 'lua_5.4.7.orig.tar.gz', size: 258, sha256: 'aa', sha1: 'bb', md5: 'cc' }],
  }];
  const txt = sourcesDeb822(rows);
  assert.match(txt, /^Package: lua$/m);
  assert.match(txt, /^Directory: pool\/main\/l\/lua$/m);
  assert.match(txt, /^Build-Depends: binutils \(>= 2\)$/m);
  assert.match(txt, /^Files:\n cc 258 lua_5\.4\.7\.orig\.tar\.gz$/m);
  assert.match(txt, /Checksums-Sha1:/);
  assert.match(txt, /Checksums-Sha256:/);
});