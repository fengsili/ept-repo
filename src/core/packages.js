// Package discovery and per-entry metadata.
//
// A package lives in <src>/pkgs/<name>/ with:
//   manifest.json      name/version + rich fields (architecture, relations…)
//   payload/           tree installed under / (arch-agnostic)
//   payload-<arch>/    arch-specific payload (overrides payload/)
//   scripts/           optional preinst/postinst/prerm/postrm hooks
//   src/               optional source tree (deb-src / ept source)
//
// Payload selection for target arch A:
//   "all"           -> payload/                (shipped to every arch)
//   "any"           -> payload-A/              (built per arch)
//   A               -> payload-A/ else payload/
//   some other arch -> not shipped to A (avoids wrong-arch ELF)
//   missing value   -> "all"
import fs from 'node:fs';
import path from 'node:path';
import { md5, shaFileMulti } from './util.js';

const UNSAFE_CHARS = /[?#%\s]/;

function hasUnsafeVersionChunk(v) {
  if (!v) return true;
  if (v[0] === '.' || v[0] === '-') return true;
  if (v.includes('/') || v.includes('\\') || v.includes('..')) return true;
  return UNSAFE_CHARS.test(v);
}

/** Real path that is inside `root` (or equal to it). */
function insideReal(root, p) {
  const rp = fs.realpathSync(p);
  const rr = fs.realpathSync(root);
  return rp === rr || rp.startsWith(rr + path.sep);
}

/** A relation manifest field as a string[]; a bare scalar becomes one item. */
export function arr(d, k) {
  let v = d[k];
  if (v === undefined) v = [];
  if (v === null) return [];
  if (!Array.isArray(v)) v = [v];
  return v
    .filter((x) => (typeof x === 'string' || typeof x === 'number') && typeof x !== 'boolean')
    .map((x) => String(x));
}

/**
 * Discover packages under pkgs/. Skips (with a warning) any directory that
 * lacks a valid manifest, has no version, has an unsafe name/version, an
 * unknown component, or a payload path that escapes the package root.
 */
export function discoverPackages(cfg) {
  const { pkgsDir, components, defaultComponent, log } = cfg;
  const packages = [];
  if (!fs.existsSync(pkgsDir)) return packages;

  const dirs = fs
    .readdirSync(pkgsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const base of dirs) {
    const pdir = path.join(pkgsDir, base);
    const mf = path.join(pdir, 'manifest.json');
    if (!fs.existsSync(mf)) {
      log(`[repo] skip ${base} (no manifest.json)`);
      continue;
    }
    let man;
    try {
      man = JSON.parse(fs.readFileSync(mf, 'utf8'));
    } catch (err) {
      log(`[repo] WARNING: skip ${base}: invalid manifest.json (${err.message})`);
      continue;
    }
    const name = man.name || base;
    const ver = man.version ?? '';
    if (!ver) {
      log(`[repo] skip ${name} (no version)`);
      continue;
    }
    let bad = false;
    for (const [field, val] of [['name', name], ['version', ver]]) {
      if (hasUnsafeVersionChunk(String(val))) {
        log(`[repo] WARNING: skip ${base}: unsafe ${field} ${JSON.stringify(val)}`);
        bad = true;
        break;
      }
    }
    if (bad) continue;

    const comp = String(man.component || defaultComponent).trim();
    if (!components.includes(comp)) {
      log(`[repo] WARNING: skip ${name}: component ${JSON.stringify(comp)} not in ` +
        `COMPONENTS [${components.join(' ')}]`);
      continue;
    }

    const p = {
      dir: pdir,
      mf,
      man,
      name,
      ver: String(ver),
      decl: String(man.architecture || 'all').trim(),
      scripts: fs.existsSync(path.join(pdir, 'scripts')) ? path.join(pdir, 'scripts') : null,
      hasSrc: fs.existsSync(path.join(pdir, 'src')),
      component: comp,
    };
    if (!insideReal(pkgsDir, pdir)) {
      log(`[repo] WARNING: skip ${name}: path escapes package root`);
      continue;
    }
    packages.push(p);
  }
  return packages;
}

/**
 * The manifest's top-level `files` list for a build token. A package that is
 * architecture "all"/"any" may ship different file sets per arch (e.g. a
 * platform header that exists only on x86) via `files-<token>`, which
 * overrides `files` for exactly that token.
 */
export function filesFor(p, token) {
  const alt = token !== null && token !== undefined && token !== 'all'
    ? p.man[`files-${token}`]
    : undefined;
  return alt !== undefined ? alt : (p.man.files ?? []);
}

/** Resolve the payload directory to use for `arch`, or [null, null]. */
export function payloadFor(p, arch, quiet = false) {
  const decl = p.decl;
  const pac = path.join(p.dir, `payload-${arch}`);
  const pgen = path.join(p.dir, 'payload');
  const dirOk = (d) => fs.existsSync(d) && fs.statSync(d).isDirectory();
  const warn = (msg) => {
    if (!quiet) p._warn?.(msg);
  };
  if (decl === 'all') {
    if (dirOk(pgen)) return [pgen, 'all'];
    warn(`${p.name}: architecture=all but no payload/ — omitted`);
    return [null, null];
  }
  if (decl === 'any') {
    if (dirOk(pac)) return [pac, arch];
    warn(`${p.name}: architecture=any but no payload-${arch}/ — omitted from ${arch}`);
    return [null, null];
  }
  if (decl === arch) {
    if (dirOk(pac)) return [pac, arch];
    if (dirOk(pgen)) return [pgen, arch];
    warn(`${p.name}: architecture=${decl} but no payload-${arch}/ or payload/ — omitted`);
    return [null, null];
  }
  return [null, null];
}

/** Sum of payload file sizes in KiB, cached by real payload path. */
export function makeInstalledSize() {
  const cache = new Map();
  return function installedSize(payload) {
    const key = fs.realpathSync(payload);
    if (cache.has(key)) return cache.get(key);
    let total = 0;
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(fp);
        } else if (ent.isFile()) {
          try {
            total += fs.statSync(fp).size;
          } catch {
            /* ignore unreadable */
          }
        }
      }
    };
    walk(payload);
    const kib = Math.floor(total / 1024);
    cache.set(key, kib);
    return kib;
  };
}

/** Newest mtime among payload files, the manifest and scripts. */
export function payloadMtime(p, payload) {
  let newest = 0;
  const visit = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        visit(fp);
      } else {
        try {
          newest = Math.max(newest, fs.statSync(fp).mtimeMs / 1000);
        } catch {
          /* ignore */
        }
      }
    }
  };
  visit(payload);
  try {
    newest = Math.max(newest, fs.statSync(p.mf).mtimeMs / 1000);
  } catch {
    /* ignore */
  }
  if (p.scripts) visit(p.scripts);
  return newest;
}

/**
 * Build one index entry (the shape both the JSON and deb822 indexes carry).
 * `urlPrefix` is the tree prefix ("/eworkos") or "" for the flat layout.
 */
export function entryDict(p, eopFile, arch, isize, urlPrefix, base) {
  const d = shaFileMulti(eopFile, ['sha256', 'sha1', 'md5']);
  const size = fs.statSync(eopFile).size;
  const comp = p.component;
  const fname = path.basename(eopFile);
  const url = `${base}${urlPrefix}/pool/${comp}/${p.name[0]}/${p.name}/${fname}`;
  let desc = p.man.description ?? '';
  if (typeof desc !== 'string') desc = String(desc);
  return {
    name: p.name,
    version: p.ver,
    architecture: p.decl === 'all' ? 'all' : arch,
    priority: p.man.priority || 'optional',
    section: p.man.section || '',
    essential: Boolean(p.man.essential || false),
    maintainer: p.man.maintainer || '',
    homepage: p.man.homepage || '',
    installed_size: isize,
    description: desc,
    description_md5: md5(Buffer.from(desc, 'utf8')),
    pre_depends: arr(d_man(p), 'pre_depends'),
    depends: arr(d_man(p), 'depends'),
    recommends: arr(d_man(p), 'recommends'),
    suggests: arr(d_man(p), 'suggests'),
    conflicts: arr(d_man(p), 'conflicts'),
    breaks: arr(d_man(p), 'breaks'),
    provides: arr(d_man(p), 'provides'),
    replaces: arr(d_man(p), 'replaces'),
    tag: arr(d_man(p), 'tag'),
    task: arr(d_man(p), 'task'),
    url,
    size,
    sha256: d.sha256,
    sha1: d.sha1,
    md5: d.md5,
  };
}

const d_man = (p) => p.man;