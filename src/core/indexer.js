// Index generation for one source tree.
//
// Per channel/component/binary-<arch> we write:
//   Packages        deb822 (apt)   +  Packages.json (JSON for ept)
//   Packages.gz/.xz compressed siblings (BYTE-IDENTICAL payload to Packages)
//   Release         per-directory Release with MD5Sum + SHA256 + JSON sibling
// and per component a `source/` directory with Sources (+.json/.gz/.xz) and
// its own Release. Contents-<arch> (+.gz) and i18n/Translation-<lang> are
// written per channel. Every index file is later copied under by-hash/.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { entryDeb822, sourcesDeb822 } from './deb822.js';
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
 * Index emitter bound to the run's writer. Writes plain + .gz (+ .xz) and
 * returns rows [{ name, size, sha256, md5 }] for the per-directory Release.
 * The compressed forms always carry exactly `data`; apt decompresses and
 * compares against the plain file's Release hash.
 */
export function makeEmitter(cfg, writeBytes) {
  const { noXz, log } = cfg;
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
      }
      entries.sort(entryOrder);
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

      cfg.log(`[repo] ${channel}/${comp}/binary-${arch}: ${entries.length} package(s) ` +
        `(${plainName} ${deb822Mode ? 'deb822' : 'json'}, ` +
        `${jsonName}, .gz${cfg.noXz ? '' : '/.xz'})`);
      if (entries.length && !allArchTokens.includes(arch)) allArchTokens.push(arch);

      const subRel = path.join(idxdir, 'Release');
      emitSubRelease(cfg, writeBytes, subRel, channel, comp, arch,
        emitIndexRows(plainPath, plainData), jsonName, jsonPath);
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
      `(${spName}, ${sjsonName}, Sources.gz${cfg.noXz ? '' : ', Sources.xz'})`);
  }

  // Contents-<arch> across all components.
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
    writeBytes(cpath, cdata);
    addFile(cpath);
    writeBytes(`${cpath}.gz`, gzip(cdata));
    addFile(`${cpath}.gz`);
    cfg.log(`[repo] ${channel}/Contents-${arch}: ${rows.length} path(s) (+.gz)`);
    if (rows.length && !allArchTokens.includes(arch)) allArchTokens.push(arch);
  }

  // i18n Translation-<lang>: newest version per (lang, name).
  const langs = new Map();
  const bestVer = new Map();
  for (const p of packages) {
    for (const [k, v] of Object.entries(p.man)) {
      if (k.startsWith('description_') && typeof v === 'string' && v) {
        const lang = k.slice('description_'.length);
        if (!langs.has(lang)) langs.set(lang, new Map());
        const byname = langs.get(lang);
        const key = `${lang}\u0000${p.name}`;
        const prev = bestVer.get(key);
        if (!byname.has(p.name) || prev === undefined || vercmp(p.ver, prev) > 0) {
          byname.set(p.name, v);
          bestVer.set(key, p.ver);
        }
      }
    }
  }
  if (langs.size) {
    const i18ndir = path.join(dist, 'i18n');
    ensureDir(i18ndir);
    for (const [lang, byname] of langs) {
      const items = [...byname].map(([name, description]) => ({ name, description }));
      const tp = path.join(i18ndir, `Translation-${lang}`);
      writeBytes(tp, pyJsonText({ packages: items }));
      addFile(tp);
      cfg.log(`[repo] ${channel}/i18n/Translation-${lang}: ${items.length} package(s)`);
    }
  } else {
    cfg.log('[repo] Translation: (none)');
  }

  return { indexFiles, allArchTokens };
}

/** Rows for the plain index file (recomputed cheaply from its bytes). */
function emitIndexRows(plainPath, data) {
  const rows = [{ name: path.basename(plainPath), size: data.length,
    sha256: sha256(data), md5: md5(data) }];
  for (const suffix of ['.gz', '.xz']) {
    const f = `${plainPath}${suffix}`;
    if (!fs.existsSync(f)) continue;
    const b = fs.readFileSync(f);
    rows.push({ name: path.basename(f), size: b.length, sha256: sha256(b), md5: md5(b) });
  }
  return rows;
}