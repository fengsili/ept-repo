// Index generation for one source tree.
//
// Per channel/component/binary-<arch> we write:
//   Packages        deb822 (apt)   +  Packages.json (JSON for ept)
//   Packages.gz/.xz/.zst compressed siblings (BYTE-IDENTICAL payload to Packages)
//   Release         per-directory Release with MD5Sum + SHA256 + JSON sibling
// and per component a `source/` directory with Sources (+.json/.gz/.xz/.zst) and
// its own Release. Per component we also write i18n/Translation-<lang>,
// cnf/Commands-<arch> and dep11/Components-<arch>.yml.gz; Contents-<arch>
// (+.gz/.xz/.zst) is written per channel. Every index file is later copied
// under by-hash/.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { deb822Desc, entryDeb822, sourcesDeb822 } from './deb822.js';
import { emitPdiff } from './pdiff.js';
import { entryDict, filesFor, payloadFor } from './packages.js';
import { entryOrder, vercmp } from './version.js';
import { ensureDir, md5, pyJsonText, runCapture, shaFileMulti, sha256 } from './util.js';

/** gzip with mtime=0 and OS byte 0x03, matching the reference generator. */
export function gzip(data) {
  const out = Buffer.from(zlib.gzipSync(data, { level: 9 }));
  out[4] = 0; out[5] = 0; out[6] = 0; out[7] = 0; // MTIME
  out[9] = 3; // OS = Unix
  return out;
}

/** xz via the xz CLI (FORMAT_XZ); same encoding Python's lzma writes. */
export function xz(data) {
  const r = runCapture('xz', ['-zc', '--threads=0'], { input: data, encoding: 'buffer' });
  if (r.status !== 0) throw new Error('xz compression failed');
  return r.stdout;
}

/**
 * zstd at level 19 via node:zlib (zstdCompressSync, Node >= 22.15/24), falling
 * back to the `zstd` CLI when the bundled zlib lacks the API. Single-threaded
 * on purpose: the result must not depend on the host core count.
 */
export function zstd(data) {
  if (typeof zlib.zstdCompressSync === 'function') {
    const params = {};
    if (zlib.constants?.ZSTD_c_compressionLevel !== undefined) {
      params[zlib.constants.ZSTD_c_compressionLevel] = 19;
    }
    return Buffer.from(zlib.zstdCompressSync(data, { params }));
  }
  const r = runCapture('zstd', ['-19', '-q', '-c'], { input: data, encoding: 'buffer' });
  if (r.status !== 0) throw new Error('zstd compression failed');
  return r.stdout;
}

/**
 * Index emitter bound to the run's writer. Writes plain + .gz (+ .xz, + .zst)
 * and returns rows [{ name, size, sha256, md5 }] for the per-directory Release.
 * The compressed forms always carry exactly `data`; apt decompresses and
 * compares against the plain file's Release hash.
 */
export function makeEmitter(cfg, writeBytes) {
  const { noXz, noZst, log } = cfg;
  return function emitIndex(file, data, doGz = true, doXz = true) {
    const rows = [];
    const put = (p, b) => {
      writeBytes(p, b);
      rows.push({ name: path.basename(p), size: b.length, sha256: sha256(b), md5: md5(b) });
    };
    put(file, data);
    if (doGz) put(`${file}.gz`, gzip(data));
    if (doXz && !noXz) {
      try {
        put(`${file}.xz`, xz(data));
      } catch (err) {
        log(`[repo] WARNING: xz failed for ${path.basename(file)} (${err.message}); .xz skipped`);
      }
    }
    if (!noZst) {
      try {
        put(`${file}.zst`, zstd(data));
      } catch (err) {
        log(`[repo] WARNING: zstd failed for ${path.basename(file)} (${err.message}); .zst skipped`);
      }
    }
    return rows;
  };
}

/** Per-arch (or source) Release: index identity + its own checksum sections. */
export function emitSubRelease(cfg, writeBytes, file, channel, comp, arch, rows, jsonName,
  jsonPath) {
  const all = rows.slice();
  if (jsonName && jsonPath && fs.existsSync(jsonPath)) {
    const d = shaFileMulti(jsonPath, ['sha256', 'md5']);
    all.push({ name: jsonName, size: fs.statSync(jsonPath).size, ...d });
  }
  const lines = [
    `Archive: ${channel}`, `Origin: ${cfg.origin}`, `Label: ${cfg.label}`,
    `Version: ${cfg.version}`, `Component: ${comp}`, `Architecture: ${arch}`,
  ];
  if (!cfg.noByHash) lines.push('Acquire-By-Hash: yes');
  const sorted = all.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  lines.push('MD5Sum:');
  for (const r of sorted) lines.push(` ${r.md5} ${r.size} ${r.name}`);
  lines.push('SHA256:');
  for (const r of sorted) lines.push(` ${r.sha256} ${r.size} ${r.name}`);
  writeBytes(file, `${lines.join('\n')}\n`);
}

/**
 * Build and write all per-tree index files for one channel.
 * ctx: { cfg, packages, buildEop, installedSize, writeBytes, emitIndex,
 *        expected:Set, sourceRows, urlPrefix }
 * Returns { indexFiles: [{abs, rel, size, sha256, sha1, md5}], allArchTokens }.
 */
export function writeChannelIndexes(ctx, treeRoot, channel, treeArches) {
  const { cfg, packages, buildEop, installedSize, writeBytes, emitIndex, expected } = ctx;
  const dist = path.join(treeRoot, 'dists', channel);
  const allArchTokens = [];
  const indexFiles = [];

  const addFile = (file) => {
    const abs = path.resolve(file);
    expected.add(abs);
    const rel = path.relative(dist, abs).split(path.sep).join('/');
    const d = shaFileMulti(abs, ['sha256', 'sha1', 'md5']);
    indexFiles.push({ abs, rel, size: fs.statSync(abs).size, ...d });
  };

  // Per-arch component entries (for i18n and cnf), and per-package executable
  // commands discovered while resolving each arch's payload.
  const compEntries = new Map();
  const commands = new Map();

  for (const comp of cfg.components) {
    const cpackages = packages.filter((p) => p.component === comp);
    for (const arch of treeArches) {
      const idxdir = path.join(dist, comp, `binary-${arch}`);
      ensureDir(idxdir);
      const entries = [];
      const seen = new Map();
      for (const p of cpackages) {
        const [payload, token] = payloadFor(p, arch);
        if (!payload) continue;
        const nv = `${p.name}@${p.ver}`;
        if (seen.has(nv)) {
          throw new Error(
            `duplicate package '${p.name}' version '${p.ver}' for arch ${arch} in ` +
            `channel ${channel}/${comp}: ${seen.get(nv)} vs ${p.dir} ` +
            '(same name+version; rename one)',
          );
        }
        seen.set(nv, p.dir);
        const { file: eop } = buildEop(p, payload, token, treeRoot);
        expected.add(path.resolve(eop));
        entries.push(entryDict(p, eop, arch, installedSize(payload), ctx.urlPrefix, cfg.base));
        const cmdKey = `${comp}\u0000${p.name}\u0000${p.ver}\u0000${arch}`;
        commands.set(cmdKey, executableNames(p, payload, token));
      }
      entries.sort(entryOrder);
      compEntries.set(`${comp}\u0000${arch}`, entries);
      const json = Buffer.from(pyJsonText({ packages: entries }), 'utf8');
      const stanzas = entries.map((e) => {
        const fname = `pool/${comp}/${e.name[0]}/${e.name}/${e.url.split('/').pop()}`;
        return entryDeb822(e, fname, e.size, e.sha256, e.sha1, e.md5);
      });
      const deb822 = Buffer.from(stanzas.join('\n'), 'utf8');

      // deb822 is the standard `Packages`; JSON lives beside it as
      // `Packages.json`. INDEX_FORMAT=json keeps the historical layout.
      const deb822Mode = cfg.indexFormat === 'deb822';
      const plainName = 'Packages';
      const plainData = deb822Mode ? deb822 : json;
      const jsonName = deb822Mode ? 'Packages.json' : 'Packages.deb822';
      const jsonData = deb822Mode ? json : deb822;

      const plainPath = path.join(idxdir, plainName);
      for (const r of emitIndex(plainPath, plainData)) addFile(path.join(idxdir, r.name));
      const jsonPath = path.join(idxdir, jsonName);
      writeBytes(jsonPath, jsonData);
      addFile(jsonPath);

      // apt PDiff: Packages.diff/Index + by-hash patches against the previous
      // version of this index (diffed from the deb822 `Packages` bytes, which
      // is what apt fetches and what the series' hashes must match).
      const diffDir = path.join(idxdir, 'Packages.diff');
      // The state key scopes the history to one output tree + index identity:
      // two unrelated repos built with the same state directory must never
      // diff against each other, and JSON vs deb822 Packages are different
      // bytes even for the same relative path.
      const diffKey = `${sha256(path.resolve(treeRoot)).slice(0, 12)}/` +
        `${path.relative(treeRoot, idxdir).split(path.sep).join('/')}/${plainName}` +
        `[${cfg.indexFormat}]`;
      const emittedDiffRows = cfg.noPdiff ? [] : emitPdiff(cfg, writeBytes, {
        key: diffKey,
        data: plainData,
        dir: diffDir,
        expected,
      });
      // Release lists the diff Index (plain + .gz), like Debian; the individual
      // patch files are referenced from Index's SHA256-Download section and
      // carry their own by-hash copies, so they are not repeated here.
      const diffRows = emittedDiffRows.filter((r) => r.name === 'Index' || r.name === 'Index.gz');
      for (const r of diffRows) addFile(path.join(diffDir, r.name));

      cfg.log(`[repo] ${channel}/${comp}/binary-${arch}: ${entries.length} package(s) ` +
        `(${plainName} ${deb822Mode ? 'deb822' : 'json'}, ` +
        `${jsonName}, .gz${cfg.noXz ? '' : '/.xz'}${cfg.noZst ? '' : '/.zst'})`);
      if (entries.length && !allArchTokens.includes(arch)) allArchTokens.push(arch);

      const subRel = path.join(idxdir, 'Release');
      emitSubRelease(cfg, writeBytes, subRel, channel, comp, arch,
        emitIndexRows(plainPath, plainData).concat(diffRows), jsonName, jsonPath);
      addFile(subRel);
    }

    // Sources for this component (deb822 `Sources` + JSON sibling).
    const srcdir = path.join(dist, comp, 'source');
    const srows = ctx.sourceRows
      .filter((r) => r._component === comp)
      .map(({ _component, ...rest }) => rest);
    const sraw = Buffer.from(pyJsonText({ sources: srows }), 'utf8');
    const sdeb = Buffer.from(sourcesDeb822(srows), 'utf8');
    const deb822Mode = cfg.indexFormat === 'deb822';
    const spName = 'Sources';
    const spData = deb822Mode ? sdeb : sraw;
    const sjsonName = deb822Mode ? 'Sources.json' : 'Sources.deb822';
    const sjsonData = deb822Mode ? sraw : sdeb;

    const spPath = path.join(srcdir, spName);
    const spRows = emitIndex(spPath, spData);
    for (const r of spRows) addFile(path.join(srcdir, r.name));
    const sjsonPath = path.join(srcdir, sjsonName);
    writeBytes(sjsonPath, sjsonData);
    addFile(sjsonPath);
    const sRel = path.join(srcdir, 'Release');
    emitSubRelease(cfg, writeBytes, sRel, channel, comp, 'source', spRows, sjsonName, sjsonPath);
    addFile(sRel);
    cfg.log(`[repo] ${channel}/${comp}/source: ${srows.length} source package(s) ` +
      `(${spName}, ${sjsonName}, Sources.gz${cfg.noXz ? '' : ', Sources.xz'}` +
      `${cfg.noZst ? '' : ', Sources.zst'})`);
  }

  // Contents-<arch> across all components (plain + .gz/.xz/.zst).
  for (const arch of treeArches) {
    const rowset = new Set();
    for (const p of packages) {
      const [payload, token] = payloadFor(p, arch);
      if (!payload) continue;
      for (const fp of filesFor(p, token)) {
        rowset.add(`${String(fp).replace(/^\/+/, '')}\t${p.name}`);
      }
    }
    const rows = [...rowset].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const cdata = Buffer.from(rows.map((r) => `${r}\n`).join(''), 'utf8');
    const cpath = path.join(dist, `Contents-${arch}`);
    for (const r of emitIndex(cpath, cdata)) addFile(path.join(dist, r.name));
    cfg.log(`[repo] ${channel}/Contents-${arch}: ${rows.length} path(s) ` +
      `(.gz${cfg.noXz ? '' : '/.xz'}${cfg.noZst ? '' : '/.zst'})`);
    if (rows.length && !allArchTokens.includes(arch)) allArchTokens.push(arch);
  }

  // Per-component i18n: dists/<suite>/<comp>/i18n/Translation-<lang>
  // (.xz/.gz/.zst). Debian publishes only compressed forms; we write the
  // plain form too so the suite Release can list a hash for every sibling.
  for (const comp of cfg.components) {
    const cpackages = packages.filter((p) => p.component === comp);
    const langs = new Map(); // lang -> Map(name -> description)
    const newest = new Map(); // name -> {version, english}
    for (const p of cpackages) {
      const english = typeof p.man.description === 'string' ? p.man.description : '';
      const prev = newest.get(p.name);
      if (!prev || vercmp(p.ver, prev.version) > 0) {
        newest.set(p.name, { version: p.ver, english });
      }
      // The untranslated description is the English text; manifests may also
      // carry description_<lang> keys. Nothing else is synthesized.
      const perLang = [['en', english]];
      for (const [k, v] of Object.entries(p.man)) {
        if (k.startsWith('description_') && typeof v === 'string' && v) {
          perLang.push([k.slice('description_'.length), v]);
        }
      }
      for (const [lang, text] of perLang) {
        if (typeof text !== 'string' || !text) continue;
        if (!langs.has(lang)) langs.set(lang, new Map());
        const byname = langs.get(lang);
        const seen = byname.get(p.name);
        if (!seen || vercmp(p.ver, seen.version) > 0) {
          byname.set(p.name, { version: p.ver, text });
        }
      }
    }
    if (!langs.size) {
      cfg.log(`[repo] ${channel}/${comp}/i18n: (none)`);
      continue;
    }
    const i18ndir = path.join(dist, comp, 'i18n');
    ensureDir(i18ndir);
    for (const [lang, byname] of [...langs].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const items = [...byname].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const text = items.map(([name, { text: t }]) => {
        // Description-md5 is the join key into Packages: the md5 of the
        // ENGLISH description, identical in every language file (Debian
        // semantics), not the md5 of the translated text.
        const english = newest.get(name)?.english ?? t;
        return `Package: ${name}\nDescription-md5: ${md5(Buffer.from(english, 'utf8'))}\n` +
          // Description-<lang> carries the same folding as a Packages field,
          // including the " ." convention for blank continuation lines.
          `${deb822Desc(`Description-${lang}`, t)}\n`;
      }).join('\n');
      const tp = path.join(i18ndir, `Translation-${lang}`);
      for (const r of emitIndex(tp, Buffer.from(text, 'utf8'))) addFile(path.join(i18ndir, r.name));
      cfg.log(`[repo] ${channel}/${comp}/i18n/Translation-${lang}: ${items.length} package(s)`);
    }
  }

  // Per-component cnf: dists/<suite>/<comp>/cnf/Commands-<arch> (+.gz/.xz/.zst).
  // Format matches the tag file the command-not-found DB builder reads: a
  // `suite/component/arch` header, then one stanza per package listing the
  // commands it installs. Only real executables from the package's own file
  // list count; nothing is inferred.
  for (const comp of cfg.components) {
    for (const arch of treeArches) {
      const entries = compEntries.get(`${comp}\u0000${arch}`) || [];
      const lines = [`suite: ${channel}`, `component: ${comp}`, `arch: ${arch}`, '', ''];
      let ncmd = 0;
      for (const e of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const exes = commands.get(`${comp}\u0000${e.name}\u0000${e.version}\u0000${arch}`) || [];
        if (!exes.length) continue;
        ncmd += exes.length;
        lines.push(`name: ${e.name}`, `version: ${e.version}`,
          `commands: ${exes.join(',')}`, '', '');
      }
      const cnfd = path.join(dist, comp, 'cnf');
      ensureDir(cnfd);
      const cnfPath = path.join(cnfd, `Commands-${arch}`);
      for (const r of emitIndex(cnfPath, Buffer.from(`${lines.join('\n')}`, 'utf8'))) {
        addFile(path.join(cnfd, r.name));
      }
      cfg.log(`[repo] ${channel}/${comp}/cnf/Commands-${arch}: ${ncmd} command(s) ` +
        `(.gz${cfg.noXz ? '' : '/.xz'}${cfg.noZst ? '' : '/.zst'})`);
    }
  }

  // Per-component dep11 (AppStream): dists/<suite>/<comp>/dep11/Components-<arch>.yml
  // (+.gz/.xz/.zst). There is no AppStream metadata for these packages, so this
  // is a legal but empty catalog: the DEP-11 header only, no Component entries.
  // It exists so apt's DEP-11 index target resolves instead of 404ing, and it
  // claims nothing about packages we cannot actually describe.
  for (const comp of cfg.components) {
    for (const arch of treeArches) {
      const yml = `---\nFile: DEP-11\nVersion: '0.12'\n---\n`;
      const depdir = path.join(dist, comp, 'dep11');
      ensureDir(depdir);
      // Debian publishes .yml, .yml.gz and .yml.xz; apt follows the MetaKey
      // (`.yml`) and keeps the gz form. Emit the same sibling set.
      const ypath = path.join(depdir, `Components-${arch}.yml`);
      for (const r of emitIndex(ypath, Buffer.from(yml, 'utf8'))) {
        addFile(path.join(depdir, r.name));
      }
      cfg.log(`[repo] ${channel}/${comp}/dep11/Components-${arch}.yml(.gz` +
        `${cfg.noXz ? '' : '/.xz'}${cfg.noZst ? '' : '/.zst'}): ` +
        'empty catalog (no AppStream data available; legal DEP-11 header only)');
    }
  }

  return { indexFiles, allArchTokens };
}

/**
 * Basenames of executable files the package installs under usr/bin, usr/sbin,
 * bin or sbin. Uses the selected file list and checks the payload's mode bits;
 * absent files are skipped, never guessed.
 */
function executableNames(p, payload, token) {
  const names = new Set();
  for (const fp of filesFor(p, token)) {
    const rel = String(fp).replace(/^\/+/, '');
    if (!/^(usr\/(s?bin)|s?bin)\//.test(rel)) continue;
    let st;
    try {
      st = fs.statSync(path.join(payload, rel));
    } catch {
      continue;
    }
    if (!st.isFile() || !(st.mode & 0o111)) continue;
    names.add(path.basename(rel));
  }
  return [...names].sort();
}

/** Rows for the plain index file (recomputed cheaply from its bytes). */
function emitIndexRows(plainPath, data) {
  const rows = [{ name: path.basename(plainPath), size: data.length,
    sha256: sha256(data), md5: md5(data) }];
  for (const suffix of ['.gz', '.xz', '.zst']) {
    const f = `${plainPath}${suffix}`;
    if (!fs.existsSync(f)) continue;
    const b = fs.readFileSync(f);
    rows.push({ name: path.basename(f), size: b.length, sha256: sha256(b), md5: md5(b) });
  }
  return rows;
}