// Port conformance: compares the Node re-implementation of the dpkg version
// comparator and the deb822 relation normalizer against the reference Python
// generator (loaded read-only as an oracle). Exits non-zero on divergence.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normRelAtom } from '../src/core/deb822.js';
import { verOrder, verSplit, vercmp, verrevcmp } from '../src/core/version.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORACLE = path.join(REPO, 'make-repo.py');

const PY = String.raw`
import json, sys, importlib.util
spec = importlib.util.spec_from_file_location('mr', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
req = json.load(sys.stdin)
def split3(v):
    e, u, r = m._ver_split(v)
    return [e, u, r]
json.dump({
    'vercmp':    [[a, b, m.vercmp(a, b)] for a, b in req['pairs']],
    'verrevcmp': [[a, b, m._verrevcmp(a, b)] for a, b in req['pairs']],
    'verorder':  [m._verorder(c) for c in req['chars']],
    'versplit':  [split3(v) for v in req['versions']],
    'rels':      [m._norm_rel_atom(r) for r in req['rels']],
}, sys.stdout)
`;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(0x5eed);
const VCH = '0123456789abcXYZ.+-~:';
const randVer = () => {
  const n = 1 + Math.floor(rand() * 12);
  let s = '';
  for (let i = 0; i < n; i++) s += VCH[Math.floor(rand() * VCH.length)];
  return s;
};

const manual = [
  ['1.0', '1.0-1'], ['1:0.1', '2.0'], ['1.0~rc1', '1.0'], ['5.4.7', '5.3.6'],
  ['0.9.28rc+ewok1', '0.9.28rc'], ['1.0', '1.0.0'], ['3.12.8', '3.11.11'],
  ['1.0-1-2', '1.0-1'], ['1.2.3', '1.2.3~beta'], ['', '0'],
];
const pairs = [];
for (const [a, b] of manual) { pairs.push([a, b]); pairs.push([b, a]); }
for (let i = 0; i < 300; i++) { const a = randVer(); const b = i % 3 ? randVer() : a; pairs.push([a, b]); }

const chars = [];
for (let c = 33; c < 127; c++) chars.push(String.fromCharCode(c));

const versions = [...new Set([...manual.flat(), ...pairs.slice(0, 40).flat(), '1:2.3-4', 'a~b'])];

const NAMES = ['lua', 'libc6', 'cc', 'python3', 'libc6:any', 'm++', 'gcc-12'];
const OPS = ['>=', '<=', '<<', '>>', '=', '<', '>', '!='];
const vs = ['1', '1.2', '5.4.7', '2.0-1', '1:3', '0'];
const TRAILS = ['', ' [amd64]', ' <!nocheck>', ' [arm64] <!nocheck>'];
const rels = [
  'lua>=5.4', 'foo (=1.2)', 'bar', 'libc6:any>=2.0', 'perl [amd64]',
  'foo<<2 <!nocheck>', 'a (>= 1)', 'pkg:any (<< 2) [arm64] <!nocheck>', 'y | z', 'm++>=1',
];
for (let i = 0; i < 80; i++) {
  const n = NAMES[Math.floor(rand() * NAMES.length)];
  const o = OPS[Math.floor(rand() * OPS.length)];
  const v = vs[Math.floor(rand() * vs.length)];
  const t = TRAILS[Math.floor(rand() * TRAILS.length)];
  const form = Math.floor(rand() * 3);
  rels.push(form === 0 ? `${n}${o}${v}${t}` : form === 1 ? `${n} (${o}${v})${t}` : `${n}${t}`);
}

if (!fs.existsSync(ORACLE)) {
  console.error('conformance: reference generator not found at', ORACLE, '- skipping');
  process.exit(2);
}
const payload = JSON.stringify({ pairs, chars, versions, rels });
const r = spawnSync('python3', ['-c', PY, ORACLE], { input: payload, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (r.error || r.status !== 0) {
  console.error('conformance: python oracle unavailable (status', r.status, '):', (r.stderr || r.error?.message || '').trim());
  process.exit(2);
}
const oracle = JSON.parse(r.stdout.trim());

const diffs = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push({ label, got, want });
};
pairs.forEach(([a, b], i) => {
  eq(`vercmp(${a}, ${b})`, vercmp(a, b), oracle.vercmp[i][2]);
  eq(`verrevcmp(${a}, ${b})`, verrevcmp(a, b), oracle.verrevcmp[i][2]);
});
chars.forEach((c, i) => eq(`verOrder(${JSON.stringify(c)})`, verOrder(c), oracle.verorder[i]));
versions.forEach((v, i) => eq(`verSplit(${JSON.stringify(v)})`, verSplit(v), oracle.versplit[i]));
rels.forEach((x, i) => eq(`normRelAtom(${JSON.stringify(x)})`, normRelAtom(x), oracle.rels[i]));

if (diffs.length) {
  for (const d of diffs.slice(0, 20)) {
    console.error('MISMATCH', d.label, 'got', JSON.stringify(d.got), 'want', JSON.stringify(d.want));
  }
  console.error(`conformance: ${diffs.length} mismatch(es) of ${pairs.length * 2 + chars.length + versions.length + rels.length} checks`);
  process.exit(1);
}
console.log(`conformance: OK - ${pairs.length} pairs, ${chars.length} chars, ${versions.length} split cases, ${rels.length} relation atoms all match the Python reference`);
