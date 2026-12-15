#!/usr/bin/env node
// Orchestration entry point.
//
//   node src/cli.js <src> <out> [--split-arch] [--layout=split|flat] [--incremental]
//
// Pipeline:
//   1. core: discover packages, build .eop artifacts into each tree's pool/
//   2. core: write indexes (Packages/Packages.json/Sources/Contents/by-hash),
//            suite Release/InRelease and per-directory Releases
//   3. core: export site-data.json (package list + directory trees)
//   4. site: `nuxt generate` renders every route to static HTML
//   5. merge: place the portal home/404/key at the output root, then overlay
//            each tree's dists/pool and its pre-rendered directory pages
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeBuilder } from './core/build.js';
import { ConfigError, loadConfig } from './core/config.js';
import { writeSiteData, groupPackages, NON_BROWSABLE_DIRS } from './core/emit.js';
import { makeEmitter, writeChannelIndexes } from './core/indexer.js';
import { makeInstalledSize, discoverPackages } from './core/packages.js';
import { exportPublicKey, keyFingerprint, signRelease, configureGpg } from './core/signing.js';
import { writeByHash, writeSuiteRelease } from './core/release.js';
import { ensureDir, makeWriter, runCapture, shaFileMulti } from './core/util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SITE_DIR = path.join(REPO_ROOT, 'src', 'site');
const SITE_DATA = path.join(SITE_DIR, 'data', 'site-data.json');
const NUXT_OUT = path.join(REPO_ROOT, '.output', 'public');

const X86_TOKENS = new Set(['x86_64', 'amd64', 'i386']);
const ARM_TOKENS = new Set(['aarch64', 'arm64', 'armhf', 'armel', 'arm']);

function main() {
  const cfg = loadConfig(process.argv.slice(2));
  if (cfg.help) {
    console.log('usage: [REPO_BASE=...] ept-repo <src-dir> <out-dir> ' +
      '[--split-arch] [--layout=split|flat] [--incremental]');
    return;
  }
  const { log, out } = cfg;

  // Fresh output tree unless incremental.
  if (!cfg.incremental && fs.existsSync(out)) fs.rmSync(out, { recursive: true, force: true });
  ensureDir(out);

  configureGpg(cfg);
  const writeBytes = makeWriter(cfg.incremental);
  const emitIndex = makeEmitter(cfg, writeBytes);
  const built = new Set();
  const packageList = discoverPackages(cfg);
  for (const p of packageList) p._warn = (m) => log(`[repo] WARNING: ${m}`);

  const installedSize = makeInstalledSize();
  let currentOut = null;
  const buildEop = makeBuilder({ ...cfg, get out() { return currentOut; } }, writeBytes, { built });

  // Decide the source tree(s).
  const trees = [];
  if (cfg.split) {
    const x86 = cfg.arches.filter((a) => X86_TOKENS.has(a));
    const arm = cfg.arches.filter((a) => ARM_TOKENS.has(a));
    const other = cfg.arches.filter((a) => !X86_TOKENS.has(a) && !ARM_TOKENS.has(a));
    if (other.length) {
      log(`[repo] WARNING: --split-arch: unrecognised arch token(s) ignored for tree split: ${other}`);
    }
    if (x86.length) trees.push({ prefix: 'eworkos', arches: x86 });
    if (arm.length) trees.push({ prefix: 'eworkos-ports', arches: arm });
    if (!trees.length) {
      throw new Error('--split-arch requires at least one of x86_64 / aarch64 in ARCHES ' +
        `(got ${cfg.arches})`);
    }
  } else {
    trees.push({ prefix: '', arches: cfg.arches.slice() });
  }

  // Per-tree data generation.
  const gathered = []; // raw index entries for site-data
  for (const tree of trees) {
    const prefix = tree.prefix;
    const treeRoot = prefix ? path.join(out, prefix) : out;
    const urlPrefix = prefix ? `/${prefix}` : '';
    ensureDir(treeRoot);
    currentOut = out;
    const expected = new Set();

    log(`[repo] ===== tree ${prefix || '<flat>'}: arches=${tree.arches} =====`);

    // Source packages (arch-independent) into this tree's pool.
    const sourceRows = [];
    for (const p of packageList) {
      if (!p.hasSrc) continue;
      const comp = p.component;
      const pooldir = path.join(treeRoot, 'pool', comp, p.name[0], p.name);
      ensureDir(pooldir);
      const srcarc = path.join(pooldir, `${p.name}_${p.ver}.orig.tar.gz`);
      log(`[repo] source ${p.name} ${p.ver} -> ${path.relative(out, srcarc)}`);
      const tmp = `${srcarc}.tmp`;
      const r = runCapture('tar', ['-czf', tmp, '-C', path.join(p.dir, 'src'),
        '--owner=0', '--group=0', '.']);
      if (r.status !== 0) throw new Error(`tar failed for source ${p.name} ${p.ver}`);
      const data = fs.readFileSync(tmp);
      fs.rmSync(tmp, { force: true });
      writeBytes(srcarc, data);
      expected.add(path.resolve(srcarc));
      const d = shaFileMulti(srcarc, ['sha256', 'sha1', 'md5']);
      sourceRows.push({
        name: p.name,
        version: p.ver,
        architecture: 'any',
        directory: `pool/${comp}/${p.name[0]}/${p.name}`,
        // JSON and deb822 source indexes both carry the full digest set
        // (name/size/sha256/sha1/md5), matching the reference generator.
        files: [{ name: path.basename(srcarc), size: fs.statSync(srcarc).size,
          sha256: d.sha256, sha1: d.sha1, md5: d.md5 }],
        build_depends: (awaitArr(p.man.build_depends)),
        maintainer: p.man.maintainer || '',
        _component: comp,
      });
    }

    const ctx = {
      cfg, packages: packageList, buildEop, installedSize, writeBytes, emitIndex,
      expected, sourceRows, urlPrefix,
    };

    for (const channel of cfg.channels) {
      log(`[repo] ----- channel ${channel} -----`);
      const dist = path.join(treeRoot, 'dists', channel);
      const { indexFiles, allArchTokens } = writeChannelIndexes(ctx, treeRoot, channel, tree.arches);
      if (!cfg.noByHash) {
        writeByHash(cfg, writeBytes, indexFiles, expected);
        log(`[repo] ${channel}: by-hash done`);
      }
      const rel = writeSuiteRelease(cfg, writeBytes, dist, channel, indexFiles, tree.arches,
        allArchTokens);
      expected.add(path.resolve(rel));
      signRelease(cfg, rel);
      expected.add(path.resolve(`${rel}.gpg`));
      expected.add(path.resolve(path.join(dist, 'InRelease')));
      log(`[repo] ${channel}: Release signed (Release.gpg + InRelease)`);

      // Collect entries for the landing page (read from the JSON indexes).
      for (const comp of cfg.components) {
        for (const arch of tree.arches) {
          const idxdir = path.join(dist, comp, `binary-${arch}`);
          let pk = path.join(idxdir, 'Packages.json');
          if (!fs.existsSync(pk)) pk = path.join(idxdir, 'Packages');
          if (!fs.existsSync(pk)) continue;
          let doc;
          try {
            doc = JSON.parse(fs.readFileSync(pk, 'utf8'));
          } catch {
            continue;
          }
          if (!Array.isArray(doc.packages)) continue;
          for (const p of doc.packages) {
            gathered.push({ ...p, channel, component: p.component || comp });
          }
        }
      }
    }

    if (cfg.incremental) pruneStale(treeRoot, expected, out, log);
    tree.dirsWritten = expected;
  }

  // Trust anchor: one key for both sources; each tree root gets a copy.
  const rootPub = path.join(out, 'repo.pub');
  const pubBuf = exportPublicKey(cfg);
  fs.mkdirSync(path.dirname(rootPub), { recursive: true });
  fs.writeFileSync(rootPub, pubBuf);

  let fpr = '';
  const fprPath = path.join(out, 'repo.pub.fpr');
  try {
    fpr = keyFingerprint(cfg);
    if (fpr) {
      fs.writeFileSync(fprPath, `${fpr}\n`);
      log(`[repo] key fingerprint: ${fpr}  (provision as /etc/epkg/repo.fpr; also written to ${fprPath})`);
    }
  } catch (err) {
    log(`[repo] WARNING: could not compute key fingerprint: ${err.message}`);
  }
  if (cfg.split) {
    for (const tree of trees) {
      const troot = path.join(out, tree.prefix);
      ensureDir(troot);
      fs.copyFileSync(rootPub, path.join(troot, 'repo.pub'));
      if (fpr) fs.copyFileSync(fprPath, path.join(troot, 'repo.pub.fpr'));
    }
  }

  // Site data snapshot (must precede nuxt generate).
  const treeSpecs = trees.map((t) => ({ prefix: t.prefix, root: t.prefix ? path.join(out, t.prefix) : out, arches: t.arches }));
  writeSiteData(cfg, treeSpecs, SITE_DATA, gathered);
  const routes = readRoutes(SITE_DATA);
  log(`[repo] site data: ${gathered.length} index entr(ies), ${routes.length} route(s)`);

  // Render the static site.
  generateSite(cfg);

  // Merge: portal root files + per-tree rendered directory pages.
  mergeSite(cfg, out, treeSpecs, routes);

  // Root allow-list guard (split layout only, mirrors the reference).
  if (cfg.split) {
    const allowed = new Set(['index.html', '404.html', 'repo.pub', 'repo.pub.fpr', '_headers',
      '_redirects']);
    for (const t of trees) allowed.add(t.prefix);
    const extras = fs.readdirSync(out).filter((n) => !allowed.has(n)).sort();
    if (extras.length) {
      throw new Error(`unexpected entries in output root (legacy flat-era cruft?): ` +
        `${extras.join(', ')} — remove them or update the allow-list`);
    }
  }

  const uniq = groupPackages(gathered).length;
  log(`[repo] done -> ${out}`);
  log(`[repo] ${uniq} package(s); layout=${cfg.split ? 'split' : 'flat'}; ` +
    `arches=${cfg.arches}; channels=${cfg.channels}`);
}

function awaitArr(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return [String(v)];
  return v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
}

function readRoutes(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return doc.routes || ['/'];
  } catch {
    return ['/'];
  }
}

/** Run `nuxt generate` in the repository root. */
/**
 * Turn an SSG page into a self-contained static page: strip client-side
 * hydration (the /_nuxt/*.js modules, the _payload.json preload and the
 * __NUXT_DATA__ island). The visible content is already server-rendered and
 * the CSS is inlined in a <style> block, so removing these leaves a page with
 * zero external JS/CSS/fetch dependencies that works on any static host.
 */
function stripHydration(html) {
  return html
    .replace(/\s*<link\b[^>]*?\b(?:href|as)="[^"]*\/_nuxt\/[^"]*"[^>]*>/g, '')
    .replace(/\s*<link\b[^>]*?\bhref="[^"]*\/_payload\.json[^"]*"[^>]*>/g, '')
    // Drop each script block that carries Nuxt hydration, but only that block
    // (a lazy match that cannot cross a </script>, so inline scripts elsewhere
    // are preserved and no surrounding markup is consumed).
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, (block) =>
      /\/_nuxt\/|__NUXT_DATA__|window\.__NUXT__/.test(block) ? '' : block);
}

function writeStrippedHtml(srcHtml, destHtml) {
  ensureDir(path.dirname(destHtml));
  fs.writeFileSync(destHtml, stripHydration(fs.readFileSync(srcHtml, 'utf8')));
}

function generateSite(cfg) {
  cfg.log('[repo] nuxt generate …');
  // NODE_ENV=production keeps generate in build mode.
  const r = runCapture('npx', ['nuxt', 'generate'], {
    cwd: REPO_ROOT,
    env: { ...process.env, NODE_ENV: 'production' },
  });
  if (r.status !== 0) {
    throw new Error(`nuxt generate failed:\n${r.output}`);
  }
  return r;
}

/**
 * Merge the rendered output into the final tree.
 *  - portal home/404 -> OUT/index.html, OUT/404.html
 *  - each tree's generated pages -> OUT/<prefix>/... (index.html files only;
 *    dists/ and pool/ are already in place from the core step)
 */
function mergeSite(cfg, out, treeSpecs, routes) {
  const gen = NUXT_OUT;
  if (!fs.existsSync(gen)) throw new Error(`nuxt output missing at ${gen}`);
  const home = path.join(gen, 'index.html');
  if (!fs.existsSync(home)) throw new Error('nuxt output has no index.html');
  writeStrippedHtml(home, path.join(out, 'index.html'));

  const notFound = path.join(gen, '404.html');
  if (fs.existsSync(notFound)) {
    writeStrippedHtml(notFound, path.join(out, '404.html'));
  } else {
    cfg.log('[repo] WARNING: nuxt generated no 404.html');
  }

  // Directory pages: walk generated route files and place them in the tree.
  for (const spec of treeSpecs) {
    const prefix = spec.prefix;
    const treeRoot = path.join(out, prefix);
    for (const route of routes) {
      if (prefix) {
        if (route !== `/${prefix}/` && !route.startsWith(`/${prefix}/`)) continue;
      }
      const relRoute = route.replace(/^\/+|\/+$/g, ''); // "eworkos/dists/stable"
      const srcFile = path.join(gen, relRoute, 'index.html');
      if (!fs.existsSync(srcFile)) {
        cfg.log(`[repo] WARNING: missing pre-rendered page for /${relRoute}/`);
        continue;
      }
      const dest = path.join(gen, relRoute, 'index.html');
      const target = path.join(out, relRoute, 'index.html');
      if (target === path.join(out, 'index.html')) continue;
      writeStrippedHtml(srcFile, target);
      void dest;
    }
  }
}

/** Remove files under dists/pool not in `expected` (incremental only). */
function pruneStale(treeRoot, expected, out, log) {
  // Directories that still own at least one expected file (and all their
  // ancestors) must survive the sweep; everything else — including a
  // Packages.diff/ whose patches were all retired, or an emptied binary dir —
  // is removed with its generated index.html pages.
  const keepDirs = new Set();
  for (const f of expected) {
    let d = path.dirname(f);
    while (d && !keepDirs.has(d)) {
      keepDirs.add(d);
      d = path.dirname(d);
    }
  }
  const pruneDir = (dir, root, parentDataOnly = false) => {
    if (!fs.existsSync(dir)) return;
    // Inside a data-only directory (Packages.diff and any depth below it) the
    // rendered page a previous build may have left behind is never expected.
    const dataOnly = !root &&
      (parentDataOnly || NON_BROWSABLE_DIRS.has(path.basename(dir)));
    if (!root && !keepDirs.has(path.resolve(dir)) && !dataOnly) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        log(`[repo] prune ${path.relative(out, dir)}/`);
      } catch {
        /* ignore */
      }
      return;
    }
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        pruneDir(fp, false, dataOnly);
      } else if (ent.name !== 'index.html' || dataOnly) {
        if (!expected.has(path.resolve(fp))) {
          try {
            fs.rmSync(fp);
            log(`[repo] prune ${path.relative(out, fp)}`);
          } catch {
            /* ignore */
          }
        }
      }
    }
  };
  pruneDir(path.join(treeRoot, 'dists'), true);
  pruneDir(path.join(treeRoot, 'pool'), true);
}

try {
  main();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`[repo] ERROR: ${err.message}`);
    process.exit(1);
  }
  console.error(`[repo] ERROR: ${err.message}`);
  if (err.stack && process.env.EPT_REPO_DEBUG) console.error(err.stack);
  process.exit(1);
}