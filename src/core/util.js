// Shared, dependency-free helpers for the site generator: environment
// access, process invocation, hashing, byte-exact writes, and small
// formatting utilities. Everything here is plain Node.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Read an environment variable, distinguishing "unset" from "empty". */
export function env(name, def = '') {
  return Object.prototype.hasOwnProperty.call(process.env, name)
    ? process.env[name]
    : def;
}

/** Space/comma separated list with a fallback, mirroring make-repo.py. */
export function splitList(raw, def) {
  const s = String(raw ?? '').trim();
  if (!s) return def;
  const parts = s.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  return parts.length ? parts : def;
}

/**
 * Run a command without throwing. Returns { status, output } where output is
 * stdout+stderr combined (the Python generator reports a tool's own message).
 */
export function runCapture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: opts.encoding || 'utf8',
    cwd: opts.cwd,
    env: opts.env || process.env,
    input: opts.input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: opts.stdio || ['pipe', 'pipe', 'pipe'],
  });
  if (r.error) {
    return { status: 127, output: String(r.error.message || r.error) };
  }
  const output = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  return { status: r.status === null ? 1 : r.status, output, stdout: r.stdout || '' };
}

/** Run a command and return only its exit status. */
export function run(cmd, args, opts = {}) {
  return runCapture(cmd, args, { ...opts, stdio: opts.stdio || 'ignore' }).status;
}

/** Run a command and return its stdout, throwing on failure. */
export function runOutput(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    cwd: opts.cwd,
    env: opts.env || process.env,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) {
    throw new Error(`${cmd} failed: ${String(r.stderr || r.error || '').trim()}`);
  }
  return r.stdout;
}

function digest(algos, file) {
  const hs = Object.fromEntries(algos.map((a) => [a, createHash(a)]));
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const chunk = buf.subarray(0, n);
      for (const h of Object.values(hs)) h.update(chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
  return Object.fromEntries(algos.map((a) => [a, hs[a].digest('hex')]));
}

/** Several digests of one file in a single read. */
export function shaFileMulti(file, algos = ['sha256', 'sha1', 'md5']) {
  return digest([...new Set(algos)], file);
}

/** One digest of a buffer or file path. */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function md5(data) {
  return createHash('md5').update(data).digest('hex');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Writer factory. In incremental mode a file whose bytes already match is
 * left untouched (mtime preserved); otherwise it is written. Always creates
 * parent directories.
 */
export function makeWriter(incremental) {
  return function writeBytes(file, data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (incremental) {
      try {
        if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), buf) === 0) {
          return true;
        }
      } catch {
        /* fall through and write */
      }
    }
    ensureDir(path.dirname(file) || '.');
    fs.writeFileSync(file, buf);
    return true;
  };
}

/* ------------------------------------------------------------------ *
 * Python-compatible JSON (ensure_ascii + indent=2).
 *
 * The legacy JSON indexes are compared and consumed as data. Python's
 * json.dumps defaults escape every non-ASCII code point and indent nested
 * containers by two spaces; reproducing that keeps the JSON sibling files
 * byte-identical to the reference generator where the data is identical.
 * ------------------------------------------------------------------ */
const CONTROL = {
  '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t',
  '"': '\\"', '\\': '\\\\',
};

function pyString(s) {
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (Object.prototype.hasOwnProperty.call(CONTROL, ch)) {
      out += CONTROL[ch];
    } else if (cp < 0x20) {
      out += `\\u${cp.toString(16).padStart(4, '0')}`;
    } else if (cp < 0x7f) {
      out += ch;
    } else if (cp <= 0xffff) {
      out += `\\u${cp.toString(16).padStart(4, '0')}`;
    } else {
      // Encode as a surrogate pair, exactly like Python's ensure_ascii.
      const v = cp - 0x10000;
      const hi = 0xd800 + (v >> 10);
      const lo = 0xdc00 + (v & 0x3ff);
      out += `\\u${hi.toString(16).padStart(4, '0')}\\u${lo.toString(16).padStart(4, '0')}`;
    }
  }
  return `${out}"`;
}

function pyScalar(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return pyString(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return 'NaN';
    return String(v);
  }
  throw new TypeError(`unsupported JSON scalar: ${typeof v}`);
}

function pyDump(v, indent, cur) {
  if (v === null || typeof v !== 'object') return pyScalar(v);
  const inner = cur + '  ';
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    const items = v.map((item) => inner + pyDump(item, indent, inner));
    return `[\n${items.join(',\n')}\n${cur}]`;
  }
  const keys = Object.keys(v);
  if (!keys.length) return '{}';
  const items = keys.map(
    (k) => `${inner}${pyString(k)}: ${pyDump(v[k], indent, inner)}`,
  );
  return `{\n${items.join(',\n')}\n${cur}}`;
}

/** Equivalent of json.dumps(obj, indent=2) with ensure_ascii=True. */
export function pyJsonDumps(obj) {
  return pyDump(obj, 0, '');
}

/** Equivalent of json.dumps(obj, indent=2) + "\n". */
export function pyJsonText(obj) {
  return `${pyJsonDumps(obj)}\n`;
}

/* ------------------------------------------------------------------ *
 * Dates. RFC 5322 forms with English names, independent of locale.
 * ------------------------------------------------------------------ */
const WDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => String(n).padStart(2, '0');

/** "Tue, 15 Dec 2026 07:01:09 UTC" (the suite Release Date format). */
export function formatReleaseDate(d = new Date()) {
  return `${WDAY[d.getUTCDay()]}, ${p2(d.getUTCDate())} ${MON[d.getUTCMonth()]} ` +
    `${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:` +
    `${p2(d.getUTCSeconds())} UTC`;
}

/** "Tue, 22 Dec 2026 07:01:09 GMT" (email.utils.formatdate(usegmt=True)). */
export function formatGmtDate(epochSeconds) {
  const d = new Date(epochSeconds * 1000);
  return `${WDAY[d.getUTCDay()]}, ${p2(d.getUTCDate())} ${MON[d.getUTCMonth()]} ` +
    `${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:` +
    `${p2(d.getUTCSeconds())} GMT`;
}

/** Compact local display timestamp for directory listings (UTC, minute). */
export function formatListingTime(epochSeconds) {
  if (!epochSeconds && epochSeconds !== 0) return '';
  const d = new Date(epochSeconds * 1000);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ` +
    `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

export function humanSize(n) {
  if (n === null || n === undefined) return '—';
  let v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v < 1024) return `${Math.trunc(v)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  for (const unit of units) {
    v /= 1024;
    if (v < 1024 || unit === 'TB') {
      const s = v.toFixed(1).replace(/0+$/, '').replace(/\.$/, '');
      return `${s} ${unit}`;
    }
  }
  return '—';
}