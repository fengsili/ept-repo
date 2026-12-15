// OpenPGP signing and trust-anchor export, driven by the gpg binary.
//
// The key lives in GNUPGHOME (default <src>/signing/gnupg); it is created on
// first run. Release/InRelease are re-signed on every build. Only the public
// key (repo.pub) and its fingerprint (repo.pub.fpr) are written into the
// output tree.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, run, runOutput } from './util.js';

export function gpgEnv(cfg) {
  return { ...process.env, GNUPGHOME: cfg.gnupgHome };
}

/** Create the signing key in GNUPGHOME if it does not exist yet. */
export function configureGpg(cfg) {
  ensureDir(path.join(cfg.src, 'signing'));
  if (!fs.existsSync(cfg.gnupgHome)) {
    fs.mkdirSync(cfg.gnupgHome, { recursive: true, mode: 0o700 });
    cfg.log(`[repo] generating OpenPGP signing key in ${cfg.gnupgHome}`);
    const rc = run('gpg', [
      '--batch', '--pinentry-mode', 'loopback',
      '--passphrase', cfg.signPassphrase,
      '--quick-generate-key', cfg.signUid, cfg.signKeyAlgo, 'sign', '0',
    ], { env: gpgEnv(cfg) });
    if (rc !== 0 || !fs.existsSync(cfg.gnupgHome)) {
      throw new Error('gpg key generation failed');
    }
  }
  return cfg.gnupgHome;
}

/** Detached-ASCII Release.gpg plus clearsigned InRelease. Throws on failure. */
export function signRelease(cfg, releasePath) {
  const env = gpgEnv(cfg);
  const base = ['--batch', '--pinentry-mode', 'loopback', '--passphrase', cfg.signPassphrase,
    '--yes'];
  const rc1 = run('gpg', [...base, '--armor', '--detach-sign', '-o', `${releasePath}.gpg`,
    releasePath], { env });
  const inRelease = path.join(path.dirname(releasePath), 'InRelease');
  const rc2 = run('gpg', [...base, '--clearsign', '-o', inRelease, releasePath], { env });
  const size = (f) => {
    try {
      return fs.statSync(f).size;
    } catch {
      return 0;
    }
  };
  if (rc1 !== 0 || rc2 !== 0 || !size(`${releasePath}.gpg`) || !size(inRelease)) {
    throw new Error('signing failed (gpg missing key or bad passphrase?)');
  }
}

/** Export the public keyring (binary OpenPGP). Throws if empty. */
export function exportPublicKey(cfg) {
  const r = spawnSync('gpg', ['--export'], {
    env: gpgEnv(cfg),
    maxBuffer: 64 * 1024 * 1024,
  });
  const buf = r.stdout || Buffer.alloc(0);
  if (r.error || (r.status !== 0 && r.status !== null) || !buf.length) {
    throw new Error('gpg --export repo.pub failed/empty');
  }
  return buf;
}

/** Return the primary key fingerprint, or '' if it cannot be determined. */
export function keyFingerprint(cfg) {
  try {
    const out = runOutput('gpg', ['--with-colons', '--fingerprint', '--list-keys'],
      { env: gpgEnv(cfg) });
    for (const line of out.split('\n')) {
      if (line.startsWith('fpr::::')) {
        const parts = line.split(':');
        if (parts[9]) return parts[9];
      }
    }
  } catch {
    /* no key yet */
  }
  return '';
}