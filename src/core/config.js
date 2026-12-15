// CLI and environment contract. Kept identical to the reference generator:
//
//   ept-repo <src-dir> <out-dir> [--split-arch] [--layout=split|flat] [--incremental]
//
// Environment (all optional):
//   REPO_BASE  public base URL baked into package URLs (default http://localhost:8080)
//   EOP_BUILD  path to eop-build (default: eop-build on PATH)
//   ARCHES     space/comma separated architectures (default: x86_64)
//   CHANNELS   space/comma separated channels (default: stable)
//   COMPONENTS space/comma separated components (default: main)
//   DEFAULT_COMPONENT  component for manifests that omit one (default: COMPONENTS[0])
//   ORIGIN / LABEL / VERSION   Release metadata
//   NO_BYHASH=1       skip by-hash copies
//   NO_XZ=1           skip .xz index compression
//   NO_ZST=1          skip .zst index compression
//   NO_PDIFF=1        skip Packages.diff/ (apt incremental index diffs)
//   PDIFF_STATE_DIR   previous-Packages cache (default ~/.cache/ept-repo/pdiff)
//   PDIFF_TRAILING_W=1  append `w` to patches (ed-complete; apt rred rejects)
//   INDEX_FORMAT      "deb822" (default) or "json"
//   SIGNING_GNUPGHOME / SIGN_PASSPHRASE / SIGN_UID / SIGN_KEY_ALGO   signing key
import path from 'node:path';
import { defaultPdiffStateDir } from './pdiff.js';
import { env, splitList } from './util.js';

const USAGE =
  'usage: [REPO_BASE=...] ept-repo <src-dir> <out-dir> ' +
  '[--split-arch] [--layout=split|flat] [--incremental]';

export class ConfigError extends Error {}

/** Parse argv into { src, out, split, layout, incremental, help }. */
export function parseArgs(argv) {
  let split = false;
  let incremental = false;
  let layout = env('LAYOUT', 'flat');
  let help = false;
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      help = true;
    } else if (a === '--split-arch') {
      split = true;
    } else if (a === '--incremental') {
      incremental = true;
    } else if (a.startsWith('--layout=')) {
      layout = a.slice('--layout='.length);
    } else if (a === '--layout') {
      i += 1;
      if (i >= argv.length) throw new ConfigError('--layout needs a value');
      layout = argv[i];
    } else if (a.startsWith('-')) {
      throw new ConfigError(`unknown option ${JSON.stringify(a)}`);
    } else {
      positional.push(a);
    }
  }
  if (help) return { help: true };
  if (positional.length < 2) throw new ConfigError(USAGE);
  if (layout !== 'flat' && layout !== 'split') {
    throw new ConfigError(`--layout must be 'flat' or 'split', got ${JSON.stringify(layout)}`);
  }
  if (layout === 'split') split = true;
  return {
    src: path.resolve(positional[0]),
    out: path.resolve(positional[1]),
    split,
    layout: split ? 'split' : 'flat',
    incremental,
  };
}

/** Resolve everything the generator needs from the environment. */
export function loadConfig(argv, overrides = {}) {
  const args = parseArgs(argv);
  if (args.help) return { ...args, help: true };
  const e = (k, d) => (k in overrides ? overrides[k] : env(k, d));

  const arches = splitList(e('ARCHES'), ['x86_64']);
  const channels = splitList(e('CHANNELS'), ['stable']);
  const components = splitList(e('COMPONENTS'), ['main']);
  const defaultComponent = e('DEFAULT_COMPONENT', components[0]);
  if (!components.includes(defaultComponent)) {
    throw new ConfigError(
      `DEFAULT_COMPONENT ${JSON.stringify(defaultComponent)} not in COMPONENTS ` +
        `[${components.join(', ')}]`,
    );
  }
  const indexFormat = String(e('INDEX_FORMAT', 'deb822')).trim().toLowerCase();
  if (indexFormat !== 'deb822' && indexFormat !== 'json') {
    throw new ConfigError(`INDEX_FORMAT must be 'deb822' or 'json', got ${JSON.stringify(indexFormat)}`);
  }

  const signPass = e('SIGN_PASSPHRASE', '');
  return {
    ...args,
    base: String(e('REPO_BASE', 'http://localhost:8080')).replace(/\/+$/, ''),
    build: e('EOP_BUILD', 'eop-build'),
    arches,
    channels,
    components,
    defaultComponent,
    origin: e('ORIGIN', 'EwokOS'),
    label: e('LABEL', 'EwokOS'),
    version: e('VERSION', '1.0'),
    noByHash: e('NO_BYHASH', '0') === '1',
    noXz: e('NO_XZ', '0') === '1',
    noZst: e('NO_ZST', '0') === '1',
    noPdiff: e('NO_PDIFF', '0') === '1',
    pdiffTrailingW: e('PDIFF_TRAILING_W', '0') === '1',
    pdiffStateDir: e('PDIFF_STATE_DIR', defaultPdiffStateDir()),
    indexFormat,
    pkgsDir: path.join(args.src, 'pkgs'),
    gnupgHome: e('SIGNING_GNUPGHOME', path.join(args.src, 'signing', 'gnupg')),
    signPassphrase: signPass,
    signUid: e('SIGN_UID', 'EwokOS Archive Signing Key <archive@ewokos.local>'),
    signKeyAlgo: e('SIGN_KEY_ALGO', 'rsa2048'),
    log: overrides.log || ((msg) => console.log(msg)),
  };
}