// dpkg version comparison: ordering must match what the client's comparator
// (pkg_core.c) considers newer, so `install <name>` resolves to the newest.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entryOrder, vercmp, verrevcmp, verSplit } from '../src/core/version.js';

const cases = [
  ['1.0', '1.0', 0],
  ['1.0', '1.1', -1],
  ['1.1', '1.0', 1],
  ['1.0-1', '1.0-2', -1],
  ['1.0', '1.0-1', -1], // missing revision == "0"
  ['1:0.1', '2.0', 1], // epoch dominates
  ['1.0~rc1', '1.0', -1], // tilde sorts before nothing
  ['1.0~rc1', '1.0~rc2', -1],
  ['2.0', '1.9', 1],
  ['1.10', '1.9', 1], // numeric, not lexicographic
  ['1.0', '1.0.0', -1],
  ['5.4.7', '5.3.6', 1],
  ['3.12.8', '3.11.11', 1],
  ['3.11.11', '3.10.16', 1],
  ['0.9.28rc+ewok1', '0.9.28rc', 1],
  ['1.0a', '1.0', 1],
  ['1.0+b1', '1.0', 1],
  ['1.0', '1.0+b1', -1],
];

for (const [a, b, want] of cases) {
  test(`vercmp(${a}, ${b})`, () => {
    const got = vercmp(a, b);
    const sign = got < 0 ? -1 : got > 0 ? 1 : 0;
    assert.equal(sign, want);
  });
}

test('vercmp is antisymmetric', () => {
  for (const [a, b] of [['1.0', '1.1'], ['1:2', '2:1'], ['1.0~x', '1.0']]) {
    assert.equal(Math.sign(vercmp(a, b)), -Math.sign(vercmp(b, a)));
  }
});

test('verSplit parses epoch/upstream/revision', () => {
  assert.deepEqual(verSplit('1:2.3-4'), [1, '2.3', '4']);
  assert.deepEqual(verSplit('2.3'), [0, '2.3', '0']);
  assert.deepEqual(verSplit('1.0-1-2'), [0, '1.0-1', '2']);
});

test('verrevcmp is zero for equal strings and orders digits numerically', () => {
  assert.equal(verrevcmp('abc', 'abc'), 0);
  assert.equal(verrevcmp('012', '12'), 0); // leading zeros are skipped: numerically equal
  assert.ok(verrevcmp('1', '2') < 0);
  assert.ok(verrevcmp('1.0~rc1', '1.0') < 0); // tilde sorts before end-of-string
});

test('entryOrder: name ascending, version newest-first', () => {
  const rows = [
    { name: 'lua', version: '5.1.5' },
    { name: 'lua', version: '5.4.7' },
    { name: 'lua', version: '5.3.6' },
    { name: 'cc', version: '0.9.28rc+ewok1' },
  ];
  rows.sort(entryOrder);
  assert.deepEqual(rows.map((r) => `${r.name}@${r.version}`), [
    'cc@0.9.28rc+ewok1',
    'lua@5.4.7',
    'lua@5.3.6',
    'lua@5.1.5',
  ]);
});