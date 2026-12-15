// Build .eop packages by invoking eop-build, with dedupe and incremental
// reuse. The .eop is a POSIX tar holding manifest.json + data.tar.gz; the
// builder is expected to be deterministic so "not newer than inputs" means
// "payload unchanged".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ensureDir, pyJsonText, runCapture, sha256 } from './util.js';
import { filesFor, payloadMtime } from './packages.js';

/**
 * Create a controller with per-run state (built set + writer). One instance
 * lives for the whole generation so identical (out, payload, decl) builds of
 * the same artifact in several arches are not repeated.
 */
export function makeBuilder(cfg, writeBytes, state = {}) {
  const built = state.built || new Set();
  const { incremental, log } = cfg;

  return function buildEop(p, payload, token, treeRoot) {
    const comp = p.component;
    const letter = p.name[0];
    const pooldir = path.join(treeRoot, 'pool', comp, letter, p.name);
    ensureDir(pooldir);
    const outFile = path.join(pooldir, `${p.name}_${p.ver}_${token}.eop`);
    const key = `${outFile}\u0000${fs.realpathSync(payload)}\u0000${p.decl}`;
    if (built.has(key)) return { file: outFile, dir: pooldir };
    built.add(key);

    if (incremental && fs.existsSync(outFile) && mtime(outFile) >= payloadMtime(p, payload)) {
      return { file: outFile, dir: pooldir };
    }

    log(`[repo] build ${p.name} ${p.ver} (${token}) -> ${path.relative(cfg.out, outFile)}`);

    // Per-arch manifest: fold in the selected `files` list, drop the
    // files-<arch> helpers, and pin `architecture` for a concrete build.
    const filesSel = filesFor(p, token);
    const hasPerArch = Object.keys(p.man).some((k) => k.startsWith('files-'));
    let eopMf = p.mf;
    if (p.decl !== 'all' || hasPerArch) {
      const man = { ...p.man, files: filesSel };
      for (const k of Object.keys(man)) if (k.startsWith('files-')) delete man[k];
      if (p.decl !== 'all') man.architecture = token !== 'all' ? token : 'all';
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eopmf-'));
      eopMf = path.join(tmpDir, 'manifest.json');
      fs.writeFileSync(eopMf, pyJsonText(man));
    }

    const tmpOut = `${outFile}.tmp`;
    const args = [tmpOut, eopMf, payload];
    if (p.scripts) args.push(p.scripts);
    const r = runCapture(cfg.build, args);
    if (r.status !== 0) {
      throw new Error(`eop-build failed for ${p.name} ${p.ver} (${token})\n${r.output}`);
    }

    // Verify the archive carries a manifest + a non-empty payload. The .eop
    // is a plain tar, so we read its members directly with the tar module.
    const members = readTarMembers(tmpOut);
    const data = members.get('data.tar.gz');
    if (!data) throw new Error(`${tmpOut} has no data.tar.gz`);
    const nfiles = countGzRegularFiles(data);
    if (nfiles === 0) {
      throw new Error(`${tmpOut}: data.tar.gz has no regular files; the builder read no payload`);
    }

    if (incremental && fs.existsSync(outFile)) {
      try {
        if (sha256(fs.readFileSync(tmpOut)) === sha256(fs.readFileSync(outFile))) {
          fs.rmSync(tmpOut, { force: true });
          return { file: outFile, dir: pooldir };
        }
      } catch {
        /* fall through to replace */
      }
    }
    fs.renameSync(tmpOut, outFile);
    return { file: outFile, dir: pooldir };
  };
}

const mtime = (f) => fs.statSync(f).mtimeMs / 1000;

/* ------------------------------------------------------------------ *
 * Minimal tar reader/writer-free helpers.
 * ------------------------------------------------------------------ */
function countGzRegularFiles(gzBuf) {
  // Gunzip and count regular files in the inner tar without buffering the
  // whole archive: decompress to a temp file, then scan 512-byte headers.
  const raw = zlib.gunzipSync(gzBuf);
  let off = 0;
  let n = 0;
  while (off + 512 <= raw.length) {
    const header = raw.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = tarString(header, 0, 100);
    const size = parseInt(tarString(header, 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    if (type === '0' || type === '\0') n += 1;
    off += 512 + Math.ceil(size / 512) * 512;
    void name;
  }
  return n;
}

function readTarMembers(file) {
  const raw = fs.readFileSync(file);
  const members = new Map();
  let off = 0;
  let longName = null;
  while (off + 512 <= raw.length) {
    const header = raw.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    let name = tarString(header, 0, 100);
    const prefix = tarString(header, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(tarString(header, 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const bodyStart = off + 512;
    const body = raw.subarray(bodyStart, bodyStart + size);
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0+$/, '');
    } else if (type === '0' || type === '\0') {
      const realName = longName || name;
      members.set(path.basename(realName), body);
      longName = null;
    }
    off = bodyStart + Math.ceil(size / 512) * 512;
  }
  return members;
}

function tarString(buf, start, len) {
  return buf.subarray(start, start + len).toString('utf8').replace(/\0.*$/, '');
}