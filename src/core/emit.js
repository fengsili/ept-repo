// Site data snapshot for the render layer.
//
// The renderer (Nuxt pages) never touches apt files; it reads one JSON
// document produced after the data layer is complete:
//   {
//     meta:  { base, label, origin, version, channels, components, arches },
//     packages: [ index entries, grouped for display ],
//     trees: { eworkos: { dirs: { "": [...], "dists": [...] , ... } },
//              eworkos-ports: { dirs: { ... } } }
//   }
// Each directory entry is { name, is_dir, size, mtime } for its DIRECT
// children (index.html itself is omitted, like the generator's listings).
import fs from 'node:fs';
import path from 'node:path';

/**
 * Directories that only carry apt data (no human-facing page). They are kept
 * out of the site-data tree and the pre-render route list so `nuxt generate`
 * never writes an index.html inside them. `Packages.diff/` holds PDiff patches
 * that apt fetches by name from the diff Index; a browsable page there would
 * be pure noise (and a dead link, since the directory is never rendered).
 */
export const NON_BROWSABLE_DIRS = new Set(['Packages.diff']);

/** Read one directory's direct children as listing entries. */
export function listEntries(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      // Data-only directories are invisible to the rendered site: no listing
      // entry (which would link to a page that is never generated) and no
      // route. The files themselves stay in the output tree untouched.
      if (NON_BROWSABLE_DIRS.has(ent.name)) continue;
      let mt = null;
      try {
        mt = fs.statSync(fp).mtimeMs / 1000;
      } catch {
        /* ignore */
      }
      out.push({ name: ent.name, is_dir: true, size: null, mtime: mt });
    } else if (ent.name !== 'index.html') {
      let size = null;
      let mt = null;
      try {
        const st = fs.statSync(fp);
        size = st.size;
        mt = st.mtimeMs / 1000;
      } catch {
        /* ignore */
      }
      out.push({ name: ent.name, is_dir: false, size, mtime: mt });
    }
  }
  return out;
}

/**
 * Walk `root` and return { dirs, routes } where dirs maps a POSIX relative
 * path ("", "dists", "dists/stable", …) to its direct entries, and routes is
 * the list of prerender paths ("/eworkos/", "/eworkos/dists/", …). `prefix`
 * is the URL segment ("eworkos"); for the flat layout it is "".
 */
export function walkTree(root, prefix) {
  const dirs = {};
  const routes = [];
  const baseUrl = prefix ? `/${prefix}` : '';
  const visit = (abs, rel) => {
    dirs[rel] = listEntries(abs);
    routes.push(rel ? `${baseUrl}/${rel}/` : `${baseUrl}/`);
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      // Do not descend into data-only directories (e.g. Packages.diff and all
      // of its by-hash subdirectories): they get no route, hence no index.html.
      if (!ent.isDirectory() || NON_BROWSABLE_DIRS.has(ent.name)) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      visit(path.join(abs, ent.name), childRel);
    }
  };
  visit(root, '');
  return { dirs, routes };
}

/**
 * Aggregate raw index entries (from Packages.json) into display rows: one row
 * per (channel, component, name, version), combining arches into a badge and
 * folding sizes into a range. Mirrors the landing page's grouping.
 */
export function groupPackages(entries) {
  const sortKey = (p) => [p.channel ?? '', p.component ?? '', String(p.name ?? '').toLowerCase(),
    String(p.architecture ?? '')];
  const sorted = entries.slice().sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    for (let i = 0; i < ka.length; i += 1) {
      if (ka[i] < kb[i]) return -1;
      if (ka[i] > kb[i]) return 1;
    }
    return 0;
  });
  const order = [];
  const groups = new Map();
  for (const p of sorted) {
    const arch = String(p.architecture ?? '') || 'all';
    const key = `${p.channel}\u0000${p.component}\u0000${p.name}\u0000${p.version}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        name: p.name ?? '',
        version: p.version ?? '',
        component: p.component ?? '',
        channel: p.channel ?? '',
        description: p.description ?? '',
        arches: [],
        sizes: [],
        shas: [],
        size: p.size ?? 0,
      };
      groups.set(key, g);
      order.push(g);
    }
    if (!g.arches.includes(arch)) g.arches.push(arch);
    const sz = Number.parseInt(p.size ?? 0, 10);
    if (!Number.isNaN(sz)) g.sizes.push(sz);
    if (p.sha256 && !g.shas.includes(String(p.sha256))) g.shas.push(String(p.sha256));
  }
  return order;
}

/**
 * Write site-data.json. `trees` is { prefix: treeRoot } in display order.
 * Packages are collected from each tree's Packages.json indexes so the page
 * reflects exactly what was generated.
 */
export function writeSiteData(cfg, trees, siteDataFile, packages) {
  const treeData = {};
  const routes = ['/'];
  for (const { prefix, root } of trees) {
    const { dirs, routes: r } = walkTree(root, prefix);
    treeData[prefix || 'root'] = { dirs, prefix: prefix || '' };
    routes.push(...r);
  }
  const meta = {
    base: cfg.base,
    label: cfg.label,
    origin: cfg.origin,
    version: cfg.version,
    channels: cfg.channels,
    components: cfg.components,
    arches: [...new Set(trees.flatMap((t) => t.arches))],
  };
  const data = {
    meta,
    packages: groupPackages(packages),
    trees: treeData,
    routes,
  };
  fs.mkdirSync(path.dirname(siteDataFile), { recursive: true });
  fs.writeFileSync(siteDataFile, `${JSON.stringify(data, null, 2)}\n`);
  return { routes, data };
}