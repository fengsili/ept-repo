// apt PDiff (incremental index diffs) for a Packages index.
//
// The published ed-diff is apt-native: it carries only a/c/d commands (apt's
// rred rejects anything else). Set PDIFF_TRAILING_W=1 to publish the
// strictly-complete ed script ending with `w` instead; apt will then ignore
// every diff and re-download the full index, so that is opt-in only.
//
// For every `binary-<arch>/Packages` we remember, in a persistent state
// directory, the Packages blobs produced by earlier runs. When the current
// Packages differs from a remembered one, we generate an ed-diff with the
// system `diff -e <old> <new>`, gzip it, and publish:
//
//   <idxdir>/Packages.diff/
//     Index                      apt's diff index (plain + .gz)
//     Patch-<from8>-<to8>.patch  plain ed-diff (gzip of it is .gz)
//     Patch-<from8>-<to8>.gz
//     by-hash/SHA256/<sha256>    content-addressed copies of both forms
//
// `Index` follows the Debian/apt format, one `SHA256-*` group per field:
//
//   SHA256-Current: <sha256 of current Packages> <size>
//   SHA256-History:
//    <sha256> <size> <patch-id>
//   SHA256-Patches:
//    <sha256 of plain ed-diff> <size> <patch-id>
//   SHA256-Download:
//    <sha256 of gzip(ed-diff)> <size> <patch-id>.gz
//    <sha256 of plain ed-diff> <size> <patch-id>.patch
//
// apt matches the three groups by the patch-id (its 3rd History column), so
// all of them carry the same `Patch-<from8>-<to8>` token. It only ever
// downloads the `.gz` entry (it requires the name to end in ".gz" and strips
// it), which is why the gzip form's own sha256 is the hash it verifies. The
// `.patch` entry is not consumed by apt but is recorded so both published
// forms are covered by the index; its hash is the plain ed-diff sha256, and
// both files live under the by-hash path named by their own sha256.
//
// Every generated patch is verified by applying it with /usr/bin/ed to the
// old blob and comparing bytes with the new Packages; a transition that does
// not round-trip is dropped rather than published.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ensureDir, md5, runCapture, sha256 } from './util.js';

/** How many earlier Packages versions to keep offering patches for. */
const MAX_HISTORY = 4;

/**
 * gzip identical in shape to indexer.gzip (mtime=0, OS=Unix) without a
 * circular import; the compressed bytes must stay reproducible across runs.
 */
function gzipBytes(data) {
  const out = Buffer.from(zlib.gzipSync(data, { level: 9 }));
  out[4] = 0; out[5] = 0; out[6] = 0; out[7] = 0; // MTIME
  out[9] = 3; // OS = Unix
  return out;
}

function blobPath(stateDir, hash) {
  return path.join(stateDir, 'blobs', hash);
}

function statePath(stateDir, key) {
  return path.join(stateDir, 'indexes', `${key.replace(/[^A-Za-z0-9._-]+/g, '_')}.json`);
}

function readState(stateDir, key) {
  try {
    const doc = JSON.parse(fs.readFileSync(statePath(stateDir, key), 'utf8'));
    if (!doc || !doc.current || typeof doc.current.sha256 !== 'string') return null;
    const valid = (e) => {
      if (!e || typeof e.sha256 !== 'string' || !fs.existsSync(blobPath(stateDir, e.sha256))) {
        return false;
      }
      try {
        const b = fs.readFileSync(blobPath(stateDir, e.sha256));
        return b.length === e.size && sha256(b) === e.sha256;
      } catch {
        return false;
      }
    };
    if (!valid(doc.current)) return null;
    const history = Array.isArray(doc.history) ? doc.history.filter(valid) : [];
    // Any history entry that lost its blob breaks the patch chain; drop it and
    // everything older (history is ordered oldest -> newest).
    const firstBad = history.findIndex((e) => !valid(e));
    if (firstBad !== -1) history.length = firstBad;
    return { current: doc.current, history };
  } catch {
    return null;
  }
}

function writeState(stateDir, key, state) {
  const file = statePath(stateDir, key);
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, ...state }, null, 1)}\n`);
  fs.renameSync(tmp, file);
}

function storeBlob(stateDir, data) {
  const hash = sha256(data);
  const file = blobPath(stateDir, hash);
  if (fs.existsSync(file)) return hash;
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
  return hash;
}

/**
 * diff -e <old> <new> + trailing "w\n", verified by applying it with ed.
 * Returns {plain, gz} or null when there is nothing usable to publish.
 */
function makePatch(oldBuf, newBuf, log, what, trailingW) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdiff-'));
  const oldFile = path.join(tmpDir, 'old');
  const newFile = path.join(tmpDir, 'new');
  const edFile = path.join(tmpDir, 'ed');
  try {
    fs.writeFileSync(oldFile, oldBuf);
    fs.writeFileSync(newFile, newBuf);
    const r = runCapture('diff', ['-e', oldFile, newFile], {
      encoding: 'buffer',
      env: { ...process.env, LC_ALL: 'C' },
    });
    // 0 = identical (not expected here), 1 = differences, >1 = error. diff
    // still prints a workable script for a missing trailing newline (rc 2),
    // but that cannot round-trip through ed, so it is rejected.
    if (r.status !== 1) {
      log(`[repo] WARNING: pdiff ${what}: diff -e failed (status ${r.status}); skipped`);
      return null;
    }
    if (!Buffer.isBuffer(r.stdout) || !r.stdout.length) {
      log(`[repo] WARNING: pdiff ${what}: empty ed script; skipped`);
      return null;
    }
    // Debian archives (and therefore apt's rred) publish the script WITHOUT
    // the closing `w`: rred only understands a/c/d and treats a trailing `w`
    // as a parse error, then silently falls back to a full index download.
    // A bare ed script that ends in `w` is a complete ed script, but not one
    // apt can consume. Default: apt-compatible (no `w`); PDIFF_TRAILING_W=1
    // adds it for clients that feed the patch straight to ed.
    const plain = trailingW
      ? Buffer.concat([Buffer.from(r.stdout), Buffer.from('w\n')])
      : Buffer.from(r.stdout);

    // Round-trip check with the real ed (`w` supplied here regardless of the
    // published form): apply to a copy of the old blob; the saved file must be
    // byte-identical to the new one.
    fs.copyFileSync(oldFile, edFile);
    const ed = runCapture('ed', ['-s', edFile], {
      input: Buffer.concat([plain, Buffer.from('w\n')]),
      encoding: 'buffer',
    });
    let ok = ed.status === 0;
    if (ok) {
      try {
        ok = Buffer.compare(fs.readFileSync(edFile), newBuf) === 0;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      log(`[repo] WARNING: pdiff ${what}: ed round-trip mismatch; patch skipped`);
      return null;
    }
    return { plain, gz: gzipBytes(plain) };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Render the plain-text diff Index for one patch series. */
function renderIndex(current, patches) {
  const lines = [`SHA256-Current: ${current.sha256} ${current.size}`, 'SHA256-History:'];
  for (const p of patches) lines.push(` ${p.from.sha256} ${p.from.size} ${p.id}`);
  lines.push('SHA256-Patches:');
  for (const p of patches) {
    lines.push(` ${sha256(p.patch.plain)} ${p.patch.plain.length} ${p.id}`);
  }
  lines.push('SHA256-Download:');
  for (const p of patches) {
    lines.push(` ${sha256(p.patch.gz)} ${p.patch.gz.length} ${p.id}.gz`);
    lines.push(` ${sha256(p.patch.plain)} ${p.patch.plain.length} ${p.id}.patch`);
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

/**
 * Emit Packages.diff/ for one index. `key` identifies the index across runs;
 * `data` is the current plain Packages content.
 *
 * Returns rows for the per-arch Release ([{name,size,sha256,md5}] for Index
 * and Index.gz) and records every written file in `expected`. Returns [] when
 * there is no older version to diff against.
 */
export function emitPdiff(cfg, writeBytes, { key, data, dir, expected }) {
  const { log } = cfg;
  const trailingW = cfg.pdiffTrailingW === true;
  const stateDir = cfg.pdiffStateDir;
  const now = Math.floor(Date.now() / 1000);
  const state = readState(stateDir, key);
  const newHash = sha256(data);

  const current = state ? state.current : null;
  const unchanged = current && current.sha256 === newHash;
  // History is oldest -> newest and excludes the current version.
  const chain = state ? state.history.slice() : [];
  if (current && !unchanged) chain.push(current);
  // De-duplicate a hash that is already somewhere in the chain.
  const seen = new Set();
  const uniqueChain = chain.filter((e) => {
    if (seen.has(e.sha256)) return false;
    seen.add(e.sha256);
    return true;
  });

  if (!uniqueChain.length) {
    // First build, or the only remembered version is the current one.
    if (!unchanged) {
      storeBlob(stateDir, data);
      writeState(stateDir, key, {
        current: { sha256: newHash, size: data.length, mtime: now },
        history: [],
      });
    }
    return [];
  }
  if (unchanged) {
    // Nothing new: do not extend history and do not touch the state. The
    // Index/patches are still (re)written so a freshly wiped output tree gets
    // the same bytes as before.
    log(`[repo] pdiff ${key}: unchanged (${newHash.slice(0, 8)}), Index unchanged`);
  }

  // Build the patch chain oldest -> current. If a transition cannot be made
  // (or fails its ed round-trip), start the series after it.
  const targets = uniqueChain.concat([{ sha256: newHash, size: data.length, mtime: now }]);
  let patches = [];
  const usedIds = new Set();
  for (let i = 0; i < targets.length - 1; i += 1) {
    const from = targets[i];
    const to = targets[i + 1];
    const id = seriesId(from, to, usedIds);
    const oldBuf = fs.readFileSync(blobPath(stateDir, from.sha256));
    const newBuf = i + 2 === targets.length ? data
      : fs.readFileSync(blobPath(stateDir, to.sha256));
    const patch = makePatch(oldBuf, newBuf, log, `${key} ${id}`, trailingW);
    if (!patch) {
      // The series must start at the newest transition that works; drop
      // everything built so far and restart from the next source version.
      patches = [];
      continue;
    }
    usedIds.add(id);
    patches.push({ id, from, patch });
  }
  // Keep the newest MAX_HISTORY transitions; both the History rows and the
  // patch files only describe that window.
  const trimmed = patches.slice(Math.max(0, patches.length - MAX_HISTORY));

  if (!trimmed.length) {
    if (!unchanged) {
      storeBlob(stateDir, data);
      writeState(stateDir, key, {
        current: { sha256: newHash, size: data.length, mtime: now },
        history: [],
      });
    }
    return [];
  }

  const currentEntry = { sha256: newHash, size: data.length, mtime: now };
  const index = renderIndex(currentEntry, trimmed);
  const rows = [];
  const put = (name, buf) => {
    const file = path.join(dir, name);
    writeBytes(file, buf);
    expected.add(path.resolve(file));
    rows.push({ name, size: buf.length, sha256: sha256(buf), md5: md5(buf) });
  };
  put('Index', index);
  put('Index.gz', gzipBytes(index));

  for (const p of trimmed) {
    const plain = p.patch.plain;
    const gz = p.patch.gz;
    put(`${p.id}.patch`, plain);
    put(`${p.id}.gz`, gz);
    if (!cfg.noByHash) {
      for (const buf of [plain, gz]) {
        const bh = path.join(dir, 'by-hash', 'SHA256', sha256(buf));
        writeBytes(bh, buf);
        expected.add(path.resolve(bh));
      }
    }
  }
  log(`[repo] pdiff ${key}: Index with ${trimmed.length} patch(es), ` +
    `current=${newHash.slice(0, 8)}${unchanged ? ' (unchanged)' : ''}`);

  if (!unchanged) {
    // Persist the new current plus every version reachable through the kept
    // patches (their `from` blobs are already on disk; re-store to be safe).
    storeBlob(stateDir, data);
    for (const p of trimmed) storeBlob(stateDir, fs.readFileSync(blobPath(stateDir, p.from.sha256)));
    // History is exactly the `from` of each kept patch, oldest -> current. It
    // grows by one each run (oldest trimmed at MAX_HISTORY), so its last row
    // is the version clients were most recently served.
    const history = trimmed.map((p) => ({ sha256: p.from.sha256, size: p.from.size, mtime: p.from.mtime }));
    writeState(stateDir, key, { current: currentEntry, history });
  }
  return rows;
}

/** Patch id: `Patch-<from8>-<to8>` (apt keys History/Patches/Download on it). */
function seriesId(from, to, used) {
  let id = `Patch-${from.sha256.slice(0, 8)}-${to.sha256.slice(0, 8)}`;
  let n = 2;
  while (used.has(id)) {
    id = `Patch-${from.sha256.slice(0, 8)}-${to.sha256.slice(0, 8)}-${n}`;
    n += 1;
  }
  return id;
}

/** Exported for tests: the state directory resolution used by config.js. */
export function defaultPdiffStateDir() {
  return path.join(os.homedir() || '.', '.cache', 'ept-repo', 'pdiff');
}