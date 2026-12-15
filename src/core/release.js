// Suite Release/InRelease and by-hash copies.
//
// One Release per channel lists every index file (plain, compressed, JSON
// siblings, per-directory Releases, i18n, cnf, dep11) in MD5Sum/SHA1/SHA256
// sections; a single signature over it authenticates them all. The date is the
// current UTC time and Valid-Until is one week out (apt refuses stale indexes).
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, formatGmtDate, formatReleaseDate } from './util.js';

/**
 * Write immutable by-hash copies of every index file (SHA256 + MD5Sum
 * variants), unless NO_BYHASH is set. Adds each copy to `expected`.
 */
export function writeByHash(cfg, writeBytes, indexFiles, expected) {
  if (cfg.noByHash) return 0;
  let n = 0;
  for (const f of indexFiles) {
    const data = fs.readFileSync(f.abs);
    for (const [algo, hv] of [['SHA256', f.sha256], ['MD5Sum', f.md5]]) {
      const bh = path.join(path.dirname(f.abs), 'by-hash', algo, hv);
      writeBytes(bh, data);
      expected.add(path.resolve(bh));
      n += 1;
    }
  }
  return n;
}

/**
 * Render and write the suite's Release (unsigned). `indexFiles` must not
 * include this Release itself. Returns the Release path for signing.
 */
export function writeSuiteRelease(cfg, writeBytes, dist, channel, indexFiles, treeArches,
  allArchTokens) {
  const rel = path.join(dist, 'Release');
  const ordered = indexFiles
    .filter((f) => f.abs !== path.resolve(rel))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const now = new Date();
  const date = formatReleaseDate(now);
  const validUntil = formatGmtDate(Math.floor(now.getTime() / 1000) + 7 * 86400);
  const archsTok = allArchTokens.length ? allArchTokens.join(' ') : treeArches.join(' ');

  const lines = [
    `Origin: ${cfg.origin}`,
    `Label: ${cfg.label}`,
    `Suite: ${channel}`,
    `Codename: ${channel}`,
    `Version: ${cfg.version}`,
    `Date: ${date}`,
    `Valid-Until: ${validUntil}`,
    `Architectures: ${archsTok}`,
    `Components: ${cfg.components.join(' ')}`,
    `Description: ${cfg.label} ${cfg.version}`,
  ];
  if (!cfg.noByHash) lines.push('Acquire-By-Hash: yes');
  lines.push('MD5Sum:');
  for (const f of ordered) lines.push(` ${f.md5} ${f.size} ${f.rel}`);
  lines.push('SHA1:');
  for (const f of ordered) lines.push(` ${f.sha1} ${f.size} ${f.rel}`);
  lines.push('SHA256:');
  for (const f of ordered) lines.push(` ${f.sha256} ${f.size} ${f.rel}`);

  ensureDir(dist);
  writeBytes(rel, `${lines.join('\n')}\n`);
  return rel;
}