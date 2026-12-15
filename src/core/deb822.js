// deb822 (apt Packages/Sources control-file) emitters.
//
// "Field: value" lines; a continuation line starts with a space; stanzas are
// separated by one blank line. Multi-value relation fields can be wrapped at
// a space with each continuation indented by one space (apt unfolds again).
// Relation atoms are canonicalized to `name (op ver)` because apt's parser
// only accepts that form; manifests may author the compact `lua>=5.4`.
import { md5 } from './util.js';

const FOLD_WIDTH = 78;
const REL_OPS = ['<<', '<=', '>=', '>>', '=', '<', '>'];
const ATOM_RE = /^\s*([A-Za-z0-9.+\-]+(?::[A-Za-z0-9./\-]+)?)\s*(.*)$/;
const OPVER_RE = new RegExp(`^(${REL_OPS.map(escapeRe).join('|')})\\s*(.+)$`);

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalize one relation atom to canonical deb822 form. */
export function normRelAtom(input) {
  const atom = String(input).trim();
  if (!atom) return atom;
  const m = ATOM_RE.exec(atom);
  if (!m) return atom;
  const name = m[1];
  let rest = m[2].trim();
  let trail = '';
  // Peel trailing "[...]" / "<...>" restriction groups.
  for (;;) {
    const mt = /(\[[^\]]*\]|<[^>]*>)\s*$/.exec(rest);
    if (!mt) break;
    trail = mt[1] + (trail ? ` ${trail}` : '');
    rest = rest.slice(0, mt.index).trim();
  }
  const suffix = trail ? ` ${trail}` : '';
  if (!rest) return name + suffix;
  if (rest.startsWith('(')) {
    const inner = rest.slice(1).replace(/\)+$/, '').trim();
    const mm = OPVER_RE.exec(inner);
    if (!mm) return atom;
    return `${name} (${mm[1]} ${mm[2].trim()})${suffix}`;
  }
  const mm = OPVER_RE.exec(rest);
  if (mm) return `${name} (${mm[1]} ${mm[2].trim()})${suffix}`;
  return atom;
}

/** Normalize a whole relation value, preserving `a | b` alternatives. */
export function normRel(spec) {
  return String(spec).split('|').map((a) => normRelAtom(a)).join(' | ');
}

/** Render one deb822 field, folding `, `-separated clauses past the width. */
export function deb822Wrap(field, value, width = FOLD_WIDTH) {
  const firstPrefix = `${field}: `;
  let cur = firstPrefix + value;
  if (cur.length <= width || !value.includes(', ')) return cur;
  const parts = value.split(', ');
  const out = [];
  cur = firstPrefix;
  let first = true;
  parts.forEach((part, i) => {
    const piece = part + (i + 1 < parts.length ? ', ' : '');
    if (!first && cur.length + piece.length > width) {
      out.push(cur);
      cur = ` ${piece}`;
    } else {
      cur += piece;
    }
    first = false;
  });
  out.push(cur);
  return out.join('\n');
}

/** Emit a folded Description field with " ." for internal blank lines. */
export function deb822Desc(field, text) {
  const body = String(text ?? '').trim();
  if (!body) return `${field}:`;
  const lines = body.split('\n').map((ln) => ln.replace(/\s+$/, ''));
  let out = `${field}: ${lines[0]}`;
  for (const ln of lines.slice(1)) out += `\n${ln === '' ? ' .' : ` ${ln}`}`;
  return out;
}

const REL_FIELDS = [
  ['pre_depends', 'Pre-Depends'],
  ['depends', 'Depends'],
  ['recommends', 'Recommends'],
  ['suggests', 'Suggests'],
  ['conflicts', 'Conflicts'],
  ['breaks', 'Breaks'],
  ['replaces', 'Replaces'],
  ['provides', 'Provides'],
];

/**
 * Render one Packages stanza from an index entry. `filename` is the
 * pool-relative path apt resolves against the source URI.
 */
export function entryDeb822(e, filename, eopSize, sha256Hex, sha1Hex, md5Hex) {
  const lines = [
    `Package: ${e.name ?? ''}`,
    `Version: ${e.version ?? ''}`,
    `Architecture: ${e.architecture ?? 'all'}`,
  ];
  if (e.essential) lines.push('Essential: yes');
  lines.push(`Installed-Size: ${e.installed_size ?? 0}`);
  if (e.maintainer) lines.push(`Maintainer: ${e.maintainer}`);
  for (const [key, field] of REL_FIELDS) {
    const vals = e[key] || [];
    if (vals.length) lines.push(deb822Wrap(field, vals.map(normRel).join(', ')));
  }
  lines.push(deb822Desc('Description', e.description ?? ''));
  lines.push(`Description-md5: ${md5(Buffer.from(e.description ?? '', 'utf8'))}`);
  if (e.homepage) lines.push(`Homepage: ${e.homepage}`);
  if (e.tag && e.tag.length) lines.push(deb822Wrap('Tag', e.tag.join(', ')));
  if (e.section) lines.push(`Section: ${e.section}`);
  if (e.priority) lines.push(`Priority: ${e.priority}`);
  lines.push(`Filename: ${filename}`);
  lines.push(`Size: ${eopSize}`);
  lines.push(`MD5sum: ${md5Hex}`);
  lines.push(`SHA256: ${sha256Hex}`);
  if (sha1Hex) lines.push(`SHA1: ${sha1Hex}`);
  return `${lines.join('\n')}\n`;
}

/** Render a Sources index from the internal source rows. */
export function sourcesDeb822(rows) {
  const out = [];
  for (const r of rows) {
    const lines = [
      `Package: ${r.name}`,
      `Binary: ${r.name}`,
      `Version: ${r.version}`,
      `Architecture: ${r.architecture ?? 'any'}`,
    ];
    if (r.maintainer) lines.push(`Maintainer: ${r.maintainer}`);
    if (r.build_depends && r.build_depends.length) {
      lines.push(deb822Wrap('Build-Depends', r.build_depends.map(normRel).join(', ')));
    }
    lines.push(`Directory: ${r.directory}`);
    const files = r.files || [];
    if (files.length) {
      lines.push('Files:');
      for (const f of files) lines.push(` ${f.md5 ?? ''} ${f.size ?? 0} ${f.name}`);
      lines.push('Checksums-Sha1:');
      for (const f of files) lines.push(` ${f.sha1 ?? ''} ${f.size ?? 0} ${f.name}`);
      lines.push('Checksums-Sha256:');
      for (const f of files) lines.push(` ${f.sha256 ?? ''} ${f.size ?? 0} ${f.name}`);
    }
    out.push(`${lines.join('\n')}\n`);
  }
  return out.join('\n');
}