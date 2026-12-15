#!/usr/bin/env python3
"""make-repo.py — assemble an EwokOS package repository (an "eop" source) into a
static, Cloudflare-Pages-ready directory, laid out the way apt lays out a distro
archive (indexes are JSON — see README).

Supports MULTIPLE architectures and MULTIPLE channels in one run:

  dists/<channel>/InRelease | Release | Release.gpg     signed metadata (per channel)
  dists/<channel>/<comp>/binary-<arch>/Packages          binary index, deb822 (per arch)
                                  .../Packages(.gz/.xz)  same, compressed for apt
                                  .../Packages.json      same data, JSON (legacy ept)
                                  .../Release            per-arch Release (apt)
                                  .../by-hash/SHA256/<hex>   immutable copies
  dists/<channel>/<comp>/source/Sources                  source index, deb822 (deb-src)
                                  .../Sources(.gz/.xz) | Sources.json | Release
  dists/<channel>/Contents-<arch> (.gz)                  file -> package (per arch)
  dists/<channel>/i18n/Translation-<lang>                localized descriptions
  pool/<comp>/<letter>/<name>/<name>_<ver>_<arch>.eop
  pool/<comp>/<letter>/<name>/<name>_<ver>.orig.tar.gz    (source, if src/)
  repo.pub                                                OpenPGP keyring
  repo.pub.fpr                                            signing key fingerprint
  index.html                                              landing page
  404.html                                                not-found page (real 404)

One Release per channel lists every index file (all archs + components) in the
MD5Sum:, SHA1: and SHA256: sections, and a single signature over it
authenticates them all (apt's hash chain). A client (`ept`) fetches only the
binary-<its own arch>/Packages.

Index format: the standard-named `Packages`/`Sources` files are deb822 plain
text (apt-compatible) by default; the same data is also written as
`Packages.json`/`Sources.json` for the current ept client (which parses JSON).
Both forms are Release-listed and by-hash copied. Set INDEX_FORMAT=json to
restore the historical layout (`Packages` = JSON, deb822 under
`Packages.deb822*`) for deployments pinned to an older ept.
xz compression (Packages.xz / Sources.xz) is produced when Python's lzma
module is available; the Release always registers every form it wrote.

Source layout (under $SRC/pkgs):
  pkgs/<name>/manifest.json      name/version + rich fields (architecture, relations…)
  pkgs/<name>/payload/           tree installed under / (arch-agnostic, e.g. data)
  pkgs/<name>/payload-<arch>/    arch-specific payload (overrides payload/ for <arch>)
  pkgs/<name>/scripts/           optional preinst/postinst/prerm/postrm hooks
  pkgs/<name>/src/               optional source tree (deb-src / ept source)

Payload selection for target arch A:
  manifest "architecture" == "all"/"any"  -> shipped to every arch, uses payload/
  manifest "architecture" == A            -> uses payload-A/ if present else payload/
  manifest "architecture" == other arch   -> NOT shipped to A (avoids wrong-arch ELF)
  (missing "architecture" is treated as "all")

Env:
  REPO_BASE     public base URL baked into package URLs (default http://localhost:8080)
  EOP_BUILD     path to eop-build (default: eop-build on PATH)
  ARCHES        space/comma separated target tokens (default: x86_64)
  CHANNELS      space/comma separated channel names (default: stable)
  COMPONENTS    space/comma separated component names (default: main)
  ORIGIN/LABEL/VERSION   Release metadata
  NO_BYHASH=1   skip by-hash copies
  INDEX_FORMAT  "deb822" (default: `Packages` is deb822, JSON alongside as
                `Packages.json`) or "json" (legacy: `Packages` is JSON, deb822
                as `Packages.deb822`); ept switched once to read deb822
  NO_XZ=1       skip .xz index compression (only .gz + plain are written)
  SIGNING_GNUPGHOME / SIGN_PASSPHRASE / SIGN_UID / SIGN_KEY_ALGO   signing key
"""
import json, os, sys, re, subprocess, hashlib, shutil, glob, io, tarfile, tempfile, functools, time, email.utils

try:                      # .xz indexes; stdlib on CPython >= 3.3, optional here
    import lzma as _lzma
except Exception:         # pragma: no cover - older/exotic Python
    _lzma = None

def env(name, default=""):
    return os.environ.get(name, default)

def split_list(s, default):
    s = s.strip()
    if not s:
        return default
    parts = []
    for chunk in s.replace(",", " ").split():
        chunk = chunk.strip()
        if chunk:
            parts.append(chunk)
    return parts or default

def run(cmd, **kw):
    r = subprocess.run(cmd, **kw)
    return r.returncode

def run_capture(cmd, **kw):
    """Run and return (rc, combined_output) so a failure can report the tool's
    own message instead of a bare exit code."""
    r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kw)
    return r.returncode, r.stdout.decode("utf-8", "replace").strip()

def sha_file(path, algo):
    h = hashlib.new(algo)
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def sha_file_multi(path, algos):
    """Compute several digests of one file in a single pass (one file read)."""
    hs = {a: hashlib.new(a) for a in algos}
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            for h in hs.values():
                h.update(chunk)
    return {a: hs[a].hexdigest() for a in algos}

def arr(d, k):
    """A relation field as a list of strings. Manifests sometimes write a single
    relation as a bare string; normalize that to a one-element list, and drop
    non-string entries (an int here would serialize as a non-string array member
    that the C client's array reader skips)."""
    v = d.get(k, [])
    if v is None:
        return []
    if not isinstance(v, list):
        v = [v]
    return [str(x) for x in v if isinstance(x, (str, int, float)) and not isinstance(x, bool)]

# ---- deb822 emitters (apt/Packages & Sources control-file format) -----------
# deb822(5): "Field: value" lines; a continuation line starts with space; stanzas
# are separated by one blank line. Multi-value relation fields (Depends: …) can
# be wrapped at a space with each continuation indented by one space, which apt
# unfolds again — we keep them on one line when they fit (like dpkg-scanpackages
# does for short lists) and fold otherwise.
_DEB822_FOLD = 78   # soft wrap column for long relation values

_REL_OPS = ("<<", "<=", ">=", ">>", "=", "<", ">")
_ATOM_RE = re.compile(r'^\s*([A-Za-z0-9.+\-]+(?::[A-Za-z0-9./\-]+)?)\s*(.*)$')
_OPVER_RE = re.compile(r'^(' + "|".join(re.escape(o) for o in _REL_OPS) + r')\s*(.+)$')

def _norm_rel_atom(atom):
    """Normalize one relation atom to deb822 canonical form.

    Manifests write compact atoms (`lua>=5.4`, `foo (=1.2)`); apt's deb822
    parser only accepts `name (op ver)`. Straight name-only atoms pass through;
    `:arch` qualifiers and trailing `[...]`/`<...>` restrictions are preserved.
    Idempotent on canonical input. An unsupported operator (e.g. `!=`) is left
    untouched rather than emitted malformed."""
    atom = atom.strip()
    if not atom:
        return atom
    m = _ATOM_RE.match(atom)
    if not m:
        return atom
    name, rest = m.group(1), m.group(2).strip()
    trail = ""
    while True:      # peel trailing "[...]" / "<...>" restriction groups
        mt = re.search(r'(\[[^\]]*\]|<[^>]*>)\s*$', rest)
        if not mt:
            break
        trail = mt.group(1) + ((" " + trail) if trail else "")
        rest = rest[:mt.start()].strip()
    suffix = (" " + trail) if trail else ""
    if not rest:
        return name + suffix
    if rest.startswith("("):
        inner = rest[1:].rstrip(")").strip()
        mm = _OPVER_RE.match(inner)
        if not mm:
            return atom        # unparseable; leave as authored
        return f"{name} ({mm.group(1)} {mm.group(2).strip()})" + suffix
    mm = _OPVER_RE.match(rest)
    if mm:
        return f"{name} ({mm.group(1)} {mm.group(2).strip()})" + suffix
    return atom

def _norm_rel(spec):
    """Normalize a whole relation value: alternatives (`a | b`) and clauses are
    preserved; each atom is canonicalized."""
    alts = spec.split("|")
    return " | ".join(_norm_rel_atom(a) for a in alts)

def _deb822_wrap(field, value, width=_DEB822_FOLD):
    """Render one deb822 field. `value` may contain ", "-separated clauses; wrap
    at those boundaries once the line grows past `width`, with each continuation
    line indented by a single space (deb822 continuation)."""
    first_prefix = field + ": "
    out = []
    cur = first_prefix + value
    if len(cur) <= width or ", " not in value:
        return cur
    parts = value.split(", ")
    cur = first_prefix
    first = True
    for i, part in enumerate(parts):
        piece = part + (", " if i + 1 < len(parts) else "")
        if not first and len(cur) + len(piece) > width:
            out.append(cur)
            cur = " " + piece
            first = False
        else:
            cur += piece
            first = False
    out.append(cur)
    return "\n".join(out)

def _deb822_desc(field, text):
    """Emit a folded Description field: first line the synopsis, subsequent
    paragraph lines indented by one space, blank internal lines as " ." (the
    deb822 convention apt expects). `text` is our one-line manifest description."""
    text = (text or "").strip()
    if not text:
        return field + ":"
    lines = [ln.rstrip() for ln in text.splitlines()]
    # Our manifests carry a single synopsis line; if a description ever gains
    # blank-separated paragraphs, render them folded rather than mangle.
    out = field + ": " + lines[0]
    for ln in lines[1:]:
        out += "\n" + (" ." if ln == "" else " " + ln)
    return out

# Control field order follows Debian's Packages index so tools and humans see
# the canonical sequence (Package, Version, Architecture, Maintainer, …).
def entry_deb822(e, filename, eop_size, sha256, sha1, md5):
    """Render one Packages stanza from the same entry dict the JSON index uses,
    so the two formats carry identical data. `filename` is the pool-relative
    path apt resolves against the source URI (e.g. pool/main/h/hello/…eop)."""
    name = e.get("name", "")
    lines = [
        "Package: " + name,
        "Version: " + e.get("version", ""),
        "Architecture: " + e.get("architecture", "all"),
    ]
    if e.get("essential"):
        lines.append("Essential: yes")
    lines.append("Installed-Size: " + str(e.get("installed_size", 0)))
    if e.get("maintainer"):
        lines.append("Maintainer: " + e["maintainer"])
    for jkey, field in (("pre_depends", "Pre-Depends"), ("depends", "Depends"),
                        ("recommends", "Recommends"), ("suggests", "Suggests"),
                        ("conflicts", "Conflicts"), ("breaks", "Breaks"),
                        ("replaces", "Replaces"), ("provides", "Provides")):
        vals = e.get(jkey) or []
        if vals:
            lines.append(_deb822_wrap(field, ", ".join(_norm_rel(v) for v in vals)))
    lines.append(_deb822_desc("Description", e.get("description", "")))
    dmd5 = hashlib.md5(e.get("description", "").encode()).hexdigest()
    lines.append("Description-md5: " + dmd5)
    if e.get("homepage"):
        lines.append("Homepage: " + e["homepage"])
    if e.get("tag"):
        lines.append(_deb822_wrap("Tag", ", ".join(e["tag"])))
    if e.get("section"):
        lines.append("Section: " + e["section"])
    if e.get("priority"):
        lines.append("Priority: " + e["priority"])
    lines.append("Filename: " + filename)
    lines.append("Size: " + str(eop_size))
    lines.append("MD5sum: " + md5)
    lines.append("SHA256: " + sha256)
    if sha1:
        lines.append("SHA1: " + sha1)
    return "\n".join(lines) + "\n"

def sources_deb822(rows):
    """Render a Sources index (deb-src) from the internal source rows."""
    out = []
    for r in rows:
        lines = [
            "Package: " + r["name"],
            "Binary: " + r["name"],
            "Version: " + r["version"],
            "Architecture: " + r.get("architecture", "any"),
        ]
        if r.get("maintainer"):
            lines.append("Maintainer: " + r["maintainer"])
        if r.get("build_depends"):
            lines.append(_deb822_wrap("Build-Depends",
                                      ", ".join(_norm_rel(v) for v in r["build_depends"])))
        lines.append("Directory: " + r["directory"])
        files = r.get("files") or []
        if files:
            lines.append("Files:")
            for f in files:
                lines.append(" %s %d %s" % (f.get("md5", ""), f.get("size", 0), f["name"]))
            lines.append("Checksums-Sha1:")
            for f in files:
                lines.append(" %s %d %s" % (f.get("sha1", ""), f.get("size", 0), f["name"]))
            lines.append("Checksums-Sha256:")
            for f in files:
                lines.append(" %s %d %s" % (f.get("sha256", ""), f.get("size", 0), f["name"]))
        out.append("\n".join(lines) + "\n")
    return "\n".join(out)

# ---- version comparison (dpkg semantics, mirrors pkg_core.c's pkg_ver_cmp) ----
# make-repo lets one package NAME have several VERSIONS, like Debian's Packages
# (multiple stanzas, same Package:, different Version:). To make a first-match
# index consumer (ept's index_find) resolve the default `install <name>` to the
# NEWEST build, entries are sorted newest-first per name. Doing that correctly
# requires ordering versions the same way the client's own comparator does
# (verrevcmp), so we mirror it here rather than guess with a naive split.
def _verorder(c):
    if c == "":
        return 0
    o = ord(c)
    if 48 <= o <= 57:                 # digits
        return 0
    if (65 <= o <= 90) or (97 <= o <= 122):   # letters
        return o
    if c == '~':
        return -1
    return o + 256

def _verrevcmp(a, b):
    i = j = 0
    la, lb = len(a), len(b)
    while i < la or j < lb:
        first_diff = 0
        while (i < la and not a[i].isdigit()) or (j < lb and not b[j].isdigit()):
            ac = _verorder(a[i] if i < la else "")
            bc = _verorder(b[j] if j < lb else "")
            if ac != bc:
                return ac - bc
            if i < la: i += 1
            if j < lb: j += 1
        while i < la and a[i] == '0': i += 1
        while j < lb and b[j] == '0': j += 1
        while i < la and j < lb and a[i].isdigit() and b[j].isdigit():
            if not first_diff:
                first_diff = ord(a[i]) - ord(b[j])
            i += 1; j += 1
        if i < la and a[i].isdigit(): return 1
        if j < lb and b[j].isdigit(): return -1
        if first_diff: return first_diff
    return 0

def _ver_split(v):
    # dpkg version = [epoch:]upstream[-revision]; missing revision == "0".
    if '-' in v:
        up, rev = v.rsplit('-', 1)
    else:
        up, rev = v, "0"
    if ':' in up:
        ep, rest = up.split(':', 1)
        try:
            epn = int(ep)
        except ValueError:
            epn = 0
    else:
        epn, rest = 0, up
    return epn, rest, rev

def vercmp(a, b):
    """dpkg-style version compare. Returns <0 / 0 / >0 like pkg_core.c's
    pkg_ver_cmp, so our 'newest first' ordering matches what ept calls newer."""
    ae, au, ar = _ver_split(a)
    be, bu, br = _ver_split(b)
    if ae != be:
        return -1 if ae < be else 1
    r = _verrevcmp(au, bu)
    if r:
        return -1 if r < 0 else 1
    r = _verrevcmp(ar, br)
    return 0 if r == 0 else (-1 if r < 0 else 1)

def _entry_order(x, y):
    """Sort key order for index stanzas: name ascending, then version DESCENDING
    (newest first). A first-match lookup by name therefore yields the newest."""
    if x["name"] != y["name"]:
        return -1 if x["name"] < y["name"] else 1
    return vercmp(y["version"], x["version"])

def main():
    # ---- CLI: positional <src> <out>, plus layout / incremental flags ------
    #   make-repo.py <src> <out> [--split-arch] [--layout=split|flat] [--incremental]
    # --split-arch / --layout=split : emit two per-arch source trees
    #     OUT/eworkos       (x86_64 packages only)
    #     OUT/eworkos-ports (aarch64 packages only)
    #   --layout=flat (default)        : legacy single tree at OUT (dists/ + pool/)
    #   --incremental                  : keep OUT, skip rewriting unchanged files,
    #                                    prune stale files; Release/InRelease still
    #                                    re-signed every run.
    split = False
    incremental = False
    layout = env("LAYOUT", "flat")
    positional = []
    args = sys.argv[1:]
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("-h", "--help"):
            print("usage: [REPO_BASE=...] make-repo.py <src-dir> <out-dir> "
                  "[--split-arch] [--layout=split|flat] [--incremental]")
            return
        elif a == "--split-arch":
            split = True
        elif a == "--incremental":
            incremental = True
        elif a.startswith("--layout="):
            layout = a.split("=", 1)[1]
        elif a == "--layout":
            i += 1
            if i >= len(args):
                sys.exit("[repo] ERROR: --layout needs a value")
            layout = args[i]
        elif a.startswith("-"):
            sys.exit(f"[repo] ERROR: unknown option {a!r}")
        else:
            positional.append(a)
        i += 1
    if len(positional) < 2:
        sys.exit("usage: REPO_BASE=... make-repo.py <src-dir> <out-dir> "
                 "[--split-arch] [--layout=split|flat] [--incremental]")
    if layout not in ("flat", "split"):
        sys.exit(f"[repo] ERROR: --layout must be 'flat' or 'split', got {layout!r}")
    if layout == "split":
        split = True
    SRC, OUT = positional[0], positional[1]

    BASE = env("REPO_BASE", "http://localhost:8080").rstrip("/")
    BUILD = env("EOP_BUILD", "eop-build")
    ARCHES = split_list(env("ARCHES"), ["x86_64"])
    CHANNELS = split_list(env("CHANNELS"), ["stable"])
    COMPONENTS = split_list(env("COMPONENTS"), ["main"])
    DEFAULT_COMPONENT = env("DEFAULT_COMPONENT", COMPONENTS[0])
    if DEFAULT_COMPONENT not in COMPONENTS:
        raise SystemExit(f"[repo] ERROR: DEFAULT_COMPONENT {DEFAULT_COMPONENT!r} "
                         f"not in COMPONENTS {COMPONENTS}")
    ORIGIN = env("ORIGIN", "EwokOS")
    LABEL = env("LABEL", "EwokOS")
    VERSION = env("VERSION", "1.0")
    NO_BYHASH = env("NO_BYHASH", "0") == "1"
    INDEX_FORMAT = env("INDEX_FORMAT", "deb822").strip().lower()
    if INDEX_FORMAT not in ("deb822", "json"):
        raise SystemExit(f"[repo] ERROR: INDEX_FORMAT must be 'deb822' or 'json', "
                         f"got {INDEX_FORMAT!r}")
    NO_XZ = env("NO_XZ", "0") == "1" or _lzma is None
    if env("NO_XZ", "0") != "1" and _lzma is None:
        print("[repo] WARNING: lzma module unavailable; skipping .xz indexes")
    if INDEX_FORMAT == "deb822":
        print("[repo] index format: deb822 (Packages/Sources apt-readable; JSON "
              "kept as Packages.json/Sources.json). Existing ept clients read the "
              "JSON file only after an ept update; use INDEX_FORMAT=json to keep "
              "`Packages` JSON for un-updated devices.")

    PKGS = os.path.join(SRC, "pkgs")
    GPGHOME = env("SIGNING_GNUPGHOME", os.path.join(SRC, "signing", "gnupg"))
    os.environ["GNUPGHOME"] = GPGHOME

    os.makedirs(os.path.join(SRC, "signing"), exist_ok=True)
    if not os.path.isdir(GPGHOME):
        os.makedirs(GPGHOME, mode=0o700)
        print(f"[repo] generating OpenPGP signing key in {GPGHOME}")
        rc = run(["gpg", "--batch", "--pinentry-mode", "loopback",
             "--passphrase", env("SIGN_PASSPHRASE", ""),
             "--quick-generate-key",
             env("SIGN_UID", "EwokOS Archive Signing Key <archive@ewokos.local>"),
             env("SIGN_KEY_ALGO", "rsa2048"), "sign", "0"])
        if rc != 0 or not os.path.isdir(GPGHOME):
            raise SystemExit("[repo] ERROR: gpg key generation failed")

    # fresh output tree (non-incremental), or keep the existing one
    if os.path.isdir(OUT) and not incremental:
        shutil.rmtree(OUT)
    os.makedirs(OUT, exist_ok=True)

    # ---- discover packages ----
    packages = []
    def warn(msg):
        print(f"[repo] WARNING: {msg}")

    def safe_pp(p):
        rp = os.path.realpath(p["dir"])
        root = os.path.realpath(PKGS)
        return rp == root or rp.startswith(root + os.sep)

    for pdir in sorted(glob.glob(os.path.join(PKGS, "*"))):
        if not os.path.isdir(pdir):
            continue
        mf = os.path.join(pdir, "manifest.json")
        if not os.path.isfile(mf):
            print(f"[repo] skip {os.path.basename(pdir)} (no manifest.json)")
            continue
        try:
            with open(mf) as _f:
                d = json.load(_f)
        except Exception as _e:
            warn(f"skip {os.path.basename(pdir)}: invalid manifest.json ({_e})")
            continue
        name = d.get("name") or os.path.basename(pdir)
        ver = d.get("version", "")
        if not ver:
            print(f"[repo] skip {name} (no version)")
            continue
        for field, val in (("name", name), ("version", ver)):
            if (not val or val[0] in ".-" or "/" in val or "\\" in val or ".." in val
                    or any(c.isspace() or c in "?#%" for c in val)):
                warn(f"skip {os.path.basename(pdir)}: unsafe {field} {val!r}")
                name = None
                break
        if name is None:
            continue
        pk = {
            "dir": pdir, "mf": mf, "man": d, "name": name, "ver": ver,
            "decl": (d.get("architecture") or "all").strip(),
            "scripts": os.path.join(pdir, "scripts") if os.path.isdir(os.path.join(pdir, "scripts")) else None,
            "has_src": os.path.isdir(os.path.join(pdir, "src")),
        }
        comp = (d.get("component") or DEFAULT_COMPONENT).strip()
        if comp not in COMPONENTS:
            warn(f"skip {name}: component {comp!r} not in COMPONENTS {COMPONENTS}")
            continue
        pk["component"] = comp
        if not safe_pp(pk):
            warn(f"skip {name}: path escapes package root")
            continue
        packages.append(pk)

    def files_for(p, token):
        """Return the manifest's top-level `files` list for a build token.

        A package with architecture "all"/"any" that ships *different* file
        sets per arch (e.g. cc: x86_platform.h exists only on x86) may supply
        an optional `files-<token>` list; it overrides `files` for exactly that
        token. Everything else falls back to the shared `files` list. This keeps
        a single-manifest, architecture:"all"/"any" package honest with
        eop-build's "every listed file must be in the payload" contract, which
        is checked against the *selected* (per-arch) payload.
        """
        alt = p["man"].get("files-" + token) if token not in (None, "all") else None
        return alt if alt is not None else p["man"].get("files", [])

    def payload_for(p, arch, quiet=False):
        decl = p["decl"]
        pac = os.path.join(p["dir"], "payload-" + arch)
        pgen = os.path.join(p["dir"], "payload")
        if decl in ("all",):
            if os.path.isdir(pgen):
                return (pgen, "all")
            if not quiet: warn(f"{p['name']}: architecture=all but no payload/ — omitted")
            return (None, None)
        if decl in ("any",):
            if os.path.isdir(pac):
                return (pac, arch)
            if not quiet:
                warn(f"{p['name']}: architecture=any but no payload-{arch}/ — omitted from {arch}")
            return (None, None)
        if decl == arch:
            if os.path.isdir(pac):
                return (pac, arch)
            if os.path.isdir(pgen):
                return (pgen, arch)
            if not quiet: warn(f"{p['name']}: architecture={decl} but no payload-{arch}/ or payload/ — omitted")
            return (None, None)
        return (None, None)

    _isize_cache = {}
    def installed_size(payload):
        key = os.path.realpath(payload)
        if key in _isize_cache:
            return _isize_cache[key]
        tot = 0
        for r, _, fs in os.walk(payload):
            for f in fs:
                try: tot += os.path.getsize(os.path.join(r, f))
                except OSError: pass
        _isize_cache[key] = tot // 1024
        return _isize_cache[key]

    def entry_dict(p, eop, arch, isize, url_prefix=""):
        digests = sha_file_multi(eop, ("sha256", "sha1", "md5"))
        sha256, sha1, md5 = digests["sha256"], digests["sha1"], digests["md5"]
        size = os.path.getsize(eop)
        comp = p["component"]
        fname = os.path.basename(eop)
        url = f"{BASE}{url_prefix}/pool/{comp}/{p['name'][0]}/{p['name']}/{fname}"
        d = p["man"]
        desc = d.get("description", "")
        if not isinstance(desc, str): desc = str(desc)
        return {
            "name": p["name"], "version": p["ver"],
            "architecture": "all" if p["decl"] == "all" else arch,
            "priority": d.get("priority", "optional"), "section": d.get("section", ""),
            "essential": bool(d.get("essential", False)),
            "maintainer": d.get("maintainer", ""), "homepage": d.get("homepage", ""),
            "installed_size": isize, "description": desc,
            "description_md5": hashlib.md5(desc.encode()).hexdigest(),
            "pre_depends": arr(d, "pre_depends"), "depends": arr(d, "depends"),
            "recommends": arr(d, "recommends"), "suggests": arr(d, "suggests"),
            "conflicts": arr(d, "conflicts"), "breaks": arr(d, "breaks"),
            "provides": arr(d, "provides"), "replaces": arr(d, "replaces"),
            "tag": arr(d, "tag"), "task": arr(d, "task"),
            "url": url, "size": int(size), "sha256": sha256, "sha1": sha1, "md5": md5,
        }

    # ---- write helpers: incremental = skip write if bytes are identical ----
    def write_bytes(path, data):
        """Write `data` to `path`, creating parents. In incremental mode, skip
        the write (and leave mtime untouched) when the on-disk bytes already
        match. Always returns True if the file ends up correct."""
        if incremental and os.path.isfile(path):
            try:
                with open(path, "rb") as f:
                    if f.read() == data:
                        return True
            except OSError:
                pass
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return True

    def write_json(path, obj):
        write_bytes(path, (json.dumps(obj, indent=2) + "\n").encode())

    def emit_index(path, data, do_gz=True, do_xz=True):
        """Write an index file plus requested compressed siblings and return
        [(basename, size, sha256, md5)] for the files actually written. The
        compressed forms always carry exactly `data`, which is what both apt
        (decompresses, then compares to the plain Release hash) and ept
        (inflates .gz, then compares to the same hash) require."""
        import gzip as _gz
        rows = []
        def put(p, b):
            write_bytes(p, b)
            expected.add(os.path.abspath(p))
            d = hashlib.new("sha256", b).hexdigest()
            m = hashlib.md5(b).hexdigest()
            rows.append((os.path.basename(p), len(b), d, m))
        put(path, data)
        if do_gz:
            put(path + ".gz", _gz.compress(data, 9, mtime=0))
        if do_xz and not NO_XZ:
            put(path + ".xz", _lzma.compress(data, format=_lzma.FORMAT_XZ))
        return rows

    def emit_sub_release(path, channel, comp, arch, rows, json_name=None,
                         json_path=None):
        """Per-arch (or source) Release: identifies the index and carries its
        own MD5Sum/SHA256 sections. apt fetches this at
        <comp>/binary-<arch>/Release and uses it for the 'No-Support' checks
        and description; ept validates Architecture/Component from it.
        The JSON sibling (Packages.json / Sources.json) is listed too, so this
        Release describes every index file in its directory like the suite
        Release does."""
        rows = list(rows)
        if json_name and json_path and os.path.isfile(json_path):
            d = sha_file_multi(json_path, ("sha256", "md5"))
            rows.append((json_name, os.path.getsize(json_path),
                         d["sha256"], d["md5"]))
        lines = ["Archive: " + channel, "Origin: " + ORIGIN, "Label: " + LABEL,
                 "Version: " + VERSION, "Component: " + comp,
                 "Architecture: " + arch]
        if not NO_BYHASH:
            lines.append("Acquire-By-Hash: yes")
        lines.append("MD5Sum:")
        for nm, sz, s256, m5 in sorted(rows):
            lines.append(f" {m5} {sz} {nm}")
        lines.append("SHA256:")
        for nm, sz, s256, m5 in sorted(rows):
            lines.append(f" {s256} {sz} {nm}")
        write_bytes(path, ("\n".join(lines) + "\n").encode())
        expected.add(os.path.abspath(path))

    # ---- build .eop files; dedupe identical (out, payload, decl) builds ----
    built = set()

    def payload_mtime(p, payload):
        """Newest mtime among payload files + manifest + scripts: used to decide
        whether an existing .eop is still up to date (incremental skip-build)."""
        newest = 0.0
        for root, _, fs in os.walk(payload):
            for f in fs:
                try: newest = max(newest, os.path.getmtime(os.path.join(root, f)))
                except OSError: pass
        for extra in (p["mf"],):
            try: newest = max(newest, os.path.getmtime(extra))
            except OSError: pass
        if p["scripts"]:
            for root, _, fs in os.walk(p["scripts"]):
                for f in fs:
                    try: newest = max(newest, os.path.getmtime(os.path.join(root, f)))
                    except OSError: pass
        return newest

    def build_eop(p, payload, token, tree_root):
        comp = p["component"]
        letter = p["name"][0]
        pooldir = os.path.join(tree_root, "pool", comp, letter, p["name"])
        os.makedirs(pooldir, exist_ok=True)
        out = os.path.join(pooldir, f"{p['name']}_{p['ver']}_{token}.eop")
        key = (out, os.path.realpath(payload), p["decl"])
        if key in built:
            return out, pooldir
        built.add(key)
        # Incremental: reuse the existing artifact when it is newer than every
        # input (payload/manifest/scripts). eop-build output is deterministic,
        # so "not newer" is exactly "payload unchanged".
        if incremental and os.path.isfile(out) and os.path.getmtime(out) >= payload_mtime(p, payload):
            return out, pooldir
        print(f"[repo] build {p['name']} {p['ver']} ({token}) -> {os.path.relpath(out, OUT)}")
        # Pick this arch's `files` list and drop the per-arch `files-<token>`
        # helper keys so the .eop manifest carries a single, arch-correct top-
        # level `files` that matches the selected payload (eop-build checks it).
        # A per-arch list also forces a temp manifest even for architecture "all".
        files_sel = files_for(p, token)
        has_per_arch = any(k.startswith("files-") for k in p["man"])
        eop_mf = p["mf"]
        if p["decl"] != "all" or has_per_arch:
            man = dict(p["man"])
            man["files"] = files_sel
            for k in [k for k in man if k.startswith("files-")]:
                del man[k]
            if p["decl"] != "all":
                man["architecture"] = token if token != "all" else "all"
            eop_mf = os.path.join(tempfile.mkdtemp(prefix="eopmf-"), "manifest.json")
            with open(eop_mf, "w") as mf:
                json.dump(man, mf, indent=2)
                mf.write("\n")
        tmpout = out + ".tmp"
        if p["scripts"]:
            rc, outtxt = run_capture([BUILD, tmpout, eop_mf, payload, p["scripts"]])
        else:
            rc, outtxt = run_capture([BUILD, tmpout, eop_mf, payload])
        if rc != 0:
            raise SystemExit(f"[repo] ERROR: eop-build failed for {p['name']} {p['ver']} ({token})\n{outtxt}")
        with tarfile.open(tmpout, "r") as eop:
            inner = eop.extractfile("data.tar.gz")
            if inner is None:
                raise SystemExit(f"[repo] ERROR: {tmpout} has no data.tar.gz")
            gz = inner.read()
        with tarfile.open(fileobj=io.BytesIO(gz), mode="r:gz") as data:
            nfiles = sum(1 for m in data if m.isfile())
        if nfiles == 0:
            raise SystemExit(f"[repo] ERROR: {tmpout}: data.tar.gz has no regular "
                             f"files; the builder read no payload")
        # Incremental: if the freshly built artifact is byte-identical to what
        # is already on disk, drop the temp and keep the original (no rewrite).
        if incremental and os.path.isfile(out):
            try:
                if sha_file(tmpout, "sha256") == sha_file(out, "sha256"):
                    os.remove(tmpout)
                    return out, pooldir
            except OSError:
                pass
        os.replace(tmpout, out)
        return out, pooldir

    # ---- decide the source tree(s) ----------------------------------------
    #   flat  : one tree at OUT (dists/ + pool/), all arches together (legacy)
    #   split : OUT/eworkos (x86) + OUT/eworkos-ports (arm), each self-contained
    X86_TOKENS = {"x86_64", "amd64", "i386"}
    ARM_TOKENS = {"aarch64", "arm64", "armhf", "armel", "arm"}
    trees = []   # (prefix, [arch tokens])
    if split:
        x86 = [a for a in ARCHES if a in X86_TOKENS]
        arm = [a for a in ARCHES if a in ARM_TOKENS]
        other = [a for a in ARCHES if a not in X86_TOKENS and a not in ARM_TOKENS]
        if other:
            warn(f"--split-arch: unrecognised arch token(s) ignored for tree split: {other}")
        if x86:
            trees.append(("eworkos", x86))
        if arm:
            trees.append(("eworkos-ports", arm))
        if not trees:
            raise SystemExit("[repo] ERROR: --split-arch requires at least one of "
                             f"x86_64 / aarch64 in ARCHES (got {ARCHES})")
    else:
        trees.append(("", list(ARCHES)))

    for prefix, tree_arches in trees:
        tree_root = os.path.join(OUT, prefix) if prefix else OUT
        url_prefix = ("/" + prefix) if prefix else ""
        os.makedirs(tree_root, exist_ok=True)
        expected = set()   # absolute paths of every file this run intends to keep
        print(f"[repo] ===== tree {prefix or '<flat>'}: arches={tree_arches} =====")

        # ---- source packages (arch-independent) into this tree's pool ------
        source_rows = []
        for p in packages:
            if not p["has_src"]:
                continue
            comp = p["component"]
            letter = p["name"][0]
            pooldir = os.path.join(tree_root, "pool", comp, letter, p["name"])
            os.makedirs(pooldir, exist_ok=True)
            srcarc = os.path.join(pooldir, f"{p['name']}_{p['ver']}.orig.tar.gz")
            print(f"[repo] source {p['name']} {p['ver']} -> {os.path.relpath(srcarc, OUT)}")
            tmp = srcarc + ".tmp"
            rc = run(["tar", "-czf", tmp, "-C", os.path.join(p["dir"], "src"),
                      "--owner=0", "--group=0", "."])
            if rc != 0:
                raise SystemExit(f"[repo] ERROR: tar failed for source {p['name']} {p['ver']}")
            with open(tmp, "rb") as f:
                data = f.read()
            os.remove(tmp)
            write_bytes(srcarc, data)
            expected.add(os.path.abspath(srcarc))
            sdig = sha_file_multi(srcarc, ("sha256", "sha1", "md5"))
            source_rows.append({
                "name": p["name"], "version": p["ver"], "architecture": "any",
                "directory": f"pool/{comp}/{letter}/{p['name']}",
                "files": [{"name": os.path.basename(srcarc),
                           "size": os.path.getsize(srcarc),
                           "sha256": sdig["sha256"], "sha1": sdig["sha1"],
                           "md5": sdig["md5"]}],
                "build_depends": arr(p["man"], "build_depends"),
                "maintainer": p["man"].get("maintainer", ""),
                "_component": comp,
            })

        # ---- per channel ----
        for channel in CHANNELS:
            print(f"[repo] ----- channel {channel} -----")
            dist = os.path.join(tree_root, "dists", channel)
            all_arch_tokens = []
            import gzip as _gz
            for comp in COMPONENTS:
                cpackages = [p for p in packages if p["component"] == comp]
                for arch in tree_arches:
                    idxdir = os.path.join(dist, comp, "binary-" + arch)
                    os.makedirs(idxdir, exist_ok=True)
                    entries = []
                    seen_nv = {}
                    for p in cpackages:
                        payload, token = payload_for(p, arch)
                        if not payload:
                            continue
                        nv = (p["name"], p["ver"])
                        if nv in seen_nv:
                            raise SystemExit(
                                f"[repo] ERROR: duplicate package '{p['name']}' version '{p['ver']}' "
                                f"for arch {arch} in channel {channel}/{comp}: "
                                f"{seen_nv[nv]} vs {p['dir']} (same name+version; rename one)")
                        seen_nv[nv] = p["dir"]
                        eop, _ = build_eop(p, payload, token, tree_root)
                        expected.add(os.path.abspath(eop))
                        e = entry_dict(p, eop, arch, installed_size(payload), url_prefix)
                        entries.append(e)
                    entries.sort(key=functools.cmp_to_key(_entry_order))
                    # JSON form (ept reads this; also the data source for deb822)
                    raw = (json.dumps({"packages": entries}, indent=2) + "\n").encode()
                    # deb822 form (apt): identical data, control-file syntax.
                    # Filename is pool-relative; the entry's own "url" stays absolute
                    # in the JSON index for ept's direct GET.
                    stanzas = []
                    for e in entries:
                        fname = "pool/%s/%s/%s/%s" % (
                            comp, e["name"][0], e["name"],
                            e["url"].rsplit("/", 1)[-1])
                        stanzas.append(entry_deb822(e, fname, e["size"],
                                                    e["sha256"], e["sha1"], e["md5"]))
                    deb822_txt = "\n".join(stanzas).encode()
                    # deb822 is the standard `Packages`; JSON moves aside to
                    # Packages.json. INDEX_FORMAT=json keeps the old layout.
                    if INDEX_FORMAT == "deb822":
                        plain_name, plain_data = "Packages", deb822_txt
                        json_name, json_data = "Packages.json", raw
                    else:
                        plain_name, plain_data = "Packages", raw
                        json_name, json_data = "Packages.deb822", deb822_txt
                    rows = emit_index(os.path.join(idxdir, plain_name), plain_data)
                    write_bytes(os.path.join(idxdir, json_name), json_data)
                    expected.add(os.path.abspath(os.path.join(idxdir, json_name)))
                    print(f"[repo] {channel}/{comp}/binary-{arch}: {len(entries)} package(s) "
                          f"({plain_name} {'deb822' if INDEX_FORMAT == 'deb822' else 'json'}, "
                          f"{json_name}, .gz" + ("" if NO_XZ else "/.xz") + ")")
                    if entries and arch not in all_arch_tokens:
                        all_arch_tokens.append(arch)
                    emit_sub_release(os.path.join(idxdir, "Release"),
                                     channel, comp, arch, rows,
                                     json_name=json_name,
                                     json_path=os.path.join(idxdir, json_name))

                # Sources for this component: deb822 `Sources` (+ .gz/.xz), JSON
                # alongside as Sources.json (ept's deb-src reader parses JSON).
                srcdir = os.path.join(dist, comp, "source")
                srows = [{k: v for k, v in r.items() if k != "_component"}
                         for r in source_rows if r["_component"] == comp]
                sraw = (json.dumps({"sources": srows}, indent=2) + "\n").encode()
                sdeb = sources_deb822(srows).encode()
                if INDEX_FORMAT == "deb822":
                    sp_name, sp_data = "Sources", sdeb
                    json_name, json_data = "Sources.json", sraw
                else:
                    sp_name, sp_data = "Sources", sraw
                    json_name, json_data = "Sources.deb822", sdeb
                rows = emit_index(os.path.join(srcdir, sp_name), sp_data)
                write_bytes(os.path.join(srcdir, json_name), json_data)
                expected.add(os.path.abspath(os.path.join(srcdir, json_name)))
                emit_sub_release(os.path.join(srcdir, "Release"),
                                 channel, comp, "source", rows,
                                 json_name=json_name,
                                 json_path=os.path.join(srcdir, json_name))
                print(f"[repo] {channel}/{comp}/source: {len(srows)} source package(s) "
                      f"({sp_name}, {json_name}, Sources.gz" + ("" if NO_XZ else ", Sources.xz") + ")")

            # Contents-<arch> across ALL components, per arch
            for arch in tree_arches:
                rowset = set()
                for p in packages:
                    payload, token = payload_for(p, arch)
                    if not payload:
                        continue
                    for fp in files_for(p, token):
                        rowset.add((fp.lstrip("/"), p["name"]))
                rows = sorted(rowset)
                cpath = os.path.join(dist, f"Contents-{arch}")
                cdata = "".join(f"{path}\t{nm}\n" for path, nm in rows).encode()
                write_bytes(cpath, cdata)
                expected.add(os.path.abspath(cpath))
                # apt publishes the compressed form too; some tools fetch only it
                write_bytes(cpath + ".gz", _gz.compress(cdata, 9, mtime=0))
                expected.add(os.path.abspath(cpath + ".gz"))
                print(f"[repo] {channel}/Contents-{arch}: {len(rows)} path(s) (+.gz)")
                if rows and arch not in all_arch_tokens:
                    all_arch_tokens.append(arch)

            # i18n Translation-<lang>
            langs = {}
            best_ver = {}
            for p in packages:
                for k, v in p["man"].items():
                    if k.startswith("description_") and isinstance(v, str) and v:
                        lang = k[len("description_"):]
                        byname = langs.setdefault(lang, {})
                        prev = best_ver.get((lang, p["name"]))
                        if p["name"] not in byname or prev is None or vercmp(p["ver"], prev) > 0:
                            byname[p["name"]] = v
                            best_ver[(lang, p["name"])] = p["ver"]
            i18ndir = os.path.join(dist, "i18n")
            if langs:
                os.makedirs(i18ndir, exist_ok=True)
                for lang, byname in langs.items():
                    items = [{"name": nm, "description": de} for nm, de in byname.items()]
                    tp = os.path.join(i18ndir, "Translation-" + lang)
                    write_json(tp, {"packages": items})
                    expected.add(os.path.abspath(tp))
                    print(f"[repo] {channel}/i18n/Translation-{lang}: {len(items)} package(s)")
            else:
                print("[repo] Translation: (none)")

            # index files of this channel (one walk + one hash each). Only files
            # this run actually wrote are eligible: in incremental mode stale
            # leftovers (e.g. a removed component/arch's Packages) must not be
            # listed in Release nor get orphan by-hash copies. Using `expected`
            # avoids the dists-tree walk race in a single, correct pass.
            index_files = []
            for r, _, fs in os.walk(dist):
                for fn in fs:
                    fp = os.path.join(r, fn)
                    if os.path.abspath(fp) not in expected:
                        continue
                    if fn in ("Release.gpg", "InRelease", "index.html"):
                        continue
                    # A per-arch/per-component sub-Release IS an index entry apt
                    # lists in the suite Release; the suite's own Release (below)
                    # cannot list itself, and is filtered after this walk.
                    d = sha_file_multi(fp, ("sha256", "sha1", "md5"))
                    index_files.append((fp, os.path.relpath(fp, dist).replace(os.sep, "/"),
                                        os.path.getsize(fp), d["sha256"],
                                        d["sha1"], d["md5"]))

            # The suite's own Release must never appear in its checksum lists.
            rel_abs = os.path.abspath(os.path.join(dist, "Release"))
            index_files = [x for x in index_files if os.path.abspath(x[0]) != rel_abs]

            # by-hash: immutable copies of every index file
            if not NO_BYHASH:
                for fp, _, _, s, _s1, m in index_files:
                    with open(fp, "rb") as f:
                        data = f.read()
                    for algo, hv in (("SHA256", s), ("MD5Sum", m)):
                        bh = os.path.join(os.path.dirname(fp), "by-hash", algo, hv)
                        write_bytes(bh, data)
                        expected.add(os.path.abspath(bh))
                print(f"[repo] {channel}: by-hash done")

            # ---- Release: list every index file (re-signed every run) ------
            rel = os.path.join(dist, "Release")
            date = subprocess.check_output(["date", "-u", "+%a, %d %b %Y %H:%M:%S UTC"]).decode().strip()
            valid_until = email.utils.formatdate(time.time() + 7 * 86400, usegmt=True)
            archs_tok = " ".join(all_arch_tokens) if all_arch_tokens else " ".join(tree_arches)
            with open(rel, "w") as f:
                f.write(f"Origin: {ORIGIN}\n")
                f.write(f"Label: {LABEL}\n")
                f.write(f"Suite: {channel}\n")
                f.write(f"Codename: {channel}\n")
                f.write(f"Version: {VERSION}\n")
                f.write(f"Date: {date}\n")
                f.write(f"Valid-Until: {valid_until}\n")
                f.write(f"Architectures: {archs_tok}\n")
                f.write(f"Components: {' '.join(COMPONENTS)}\n")
                f.write(f"Description: {LABEL} {VERSION}\n")
                if not NO_BYHASH:
                    f.write("Acquire-By-Hash: yes\n")
                ordered = sorted(index_files, key=lambda x: x[1])
                # apt reads any of these; Debian ships MD5Sum+SHA256, SHA1 is
                # legacy but harmless and some old tools expect it.
                f.write("MD5Sum:\n")
                for _, relpath_, sz, _s256, _s1, md5 in ordered:
                    f.write(f" {md5} {sz} {relpath_}\n")
                f.write("SHA1:\n")
                for _, relpath_, sz, _s256, s1, _md5 in ordered:
                    f.write(f" {s1} {sz} {relpath_}\n")
                f.write("SHA256:\n")
                for _, relpath_, sz, s256, _s1, _md5 in ordered:
                    f.write(f" {s256} {sz} {relpath_}\n")
            expected.add(os.path.abspath(rel))

            # sign: detached binary Release.gpg + clearsigned InRelease
            rc1 = run(["gpg", "--batch", "--pinentry-mode", "loopback",
                 "--passphrase", env("SIGN_PASSPHRASE", ""), "--yes", "--armor",
                 "--detach-sign", "-o", rel + ".gpg", rel])
            inrel = os.path.join(dist, "InRelease")
            rc2 = run(["gpg", "--batch", "--pinentry-mode", "loopback",
                 "--passphrase", env("SIGN_PASSPHRASE", ""), "--yes", "--clearsign",
                 "-o", inrel, rel])
            if rc1 != 0 or rc2 != 0 or not os.path.getsize(rel + ".gpg") or \
               not os.path.getsize(inrel):
                raise SystemExit(f"[repo] ERROR: signing failed for channel {channel} "
                                 f"(gpg missing key or bad passphrase?)")
            expected.add(os.path.abspath(rel + ".gpg"))
            expected.add(os.path.abspath(inrel))
            print(f"[repo] {channel}: Release signed (Release.gpg + InRelease)")

        # ---- prune stale files from this tree (incremental only) -----------
        if incremental:
            for sub in ("dists", "pool"):
                base = os.path.join(tree_root, sub)
                if not os.path.isdir(base):
                    continue
                for r, _ds, fs in os.walk(base, topdown=False):
                    for fn in fs:
                        if fn == "index.html":
                            continue
                        fp = os.path.abspath(os.path.join(r, fn))
                        if fp not in expected:
                            try:
                                os.remove(fp)
                                print(f"[repo] prune {os.path.relpath(fp, OUT)}")
                            except OSError:
                                pass
                    try:
                        if not os.listdir(r):
                            os.rmdir(r)
                    except OSError:
                        pass

    # ---- export keyring once (site root); copy into each tree if split -----
    root_pub = os.path.join(OUT, "repo.pub")
    with open(root_pub, "wb") as f:
        rc = subprocess.run(["gpg", "--export"], stdout=f).returncode
    if rc != 0 or not os.path.getsize(root_pub):
        raise SystemExit("[repo] ERROR: gpg --export repo.pub failed/empty")

    fpr_path = os.path.join(OUT, "repo.pub.fpr")
    try:
        fpr_out = subprocess.run(["gpg", "--with-colons", "--fingerprint",
                                  "--list-keys"], capture_output=True, text=True)
        fprs = [ln.split(":")[9] for ln in fpr_out.stdout.splitlines()
                if ln.startswith("fpr::::")]
        if fprs:
            with open(fpr_path, "w") as f:
                f.write(fprs[0] + "\n")
            print(f"[repo] key fingerprint: {fprs[0]}  (provision as "
                  f"/etc/epkg/repo.fpr; also written to {fpr_path})")
    except Exception as e:
        print(f"[repo] WARNING: could not compute key fingerprint: {e}")

    # A source's trust anchor is fetched from <base>/repo.pub, and after a split
    # the base already carries the tree prefix. So each tree root gets its own
    # byte-identical copy of the key (still ONE key, shared by both sources).
    if split:
        for prefix, _ in trees:
            troot = os.path.join(OUT, prefix)
            os.makedirs(troot, exist_ok=True)
            shutil.copyfile(root_pub, os.path.join(troot, "repo.pub"))
            if os.path.exists(fpr_path):
                shutil.copyfile(fpr_path, os.path.join(troot, "repo.pub.fpr"))

    # ---- landing page at site root (portal; scans every tree) -------------
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import landing
    _pkgs = []
    arches_seen = []
    for prefix, tree_arches in trees:
        troot = os.path.join(OUT, prefix) if prefix else OUT
        for channel in CHANNELS:
            for comp in COMPONENTS:
                for arch in tree_arches:
                    idxdir = os.path.join(troot, "dists", channel, comp,
                                          "binary-" + arch)
                    # The landing page reads the JSON form: in the default
                    # (deb822) layout packages live in Packages.json; in the
                    # legacy layout the JSON form IS `Packages`.
                    pk = os.path.join(idxdir, "Packages.json")
                    if not os.path.isfile(pk):
                        pk = os.path.join(idxdir, "Packages")
                    if not os.path.isfile(pk):
                        continue
                    with open(pk) as _pf:
                        doc = json.load(_pf)
                    if "packages" not in doc:      # deb822 plain file, no JSON
                        continue
                    for p in doc["packages"]:
                        p["channel"] = channel
                        p["component"] = p.get("component") or comp
                        _pkgs.append(p)
        for a in tree_arches:
            if a not in arches_seen:
                arches_seen.append(a)
    page = landing.render({
        "base": BASE, "label": LABEL, "origin": ORIGIN, "version": VERSION,
        "channels": CHANNELS, "components": COMPONENTS, "arches": arches_seen,
    }, _pkgs)
    with open(os.path.join(OUT, "index.html"), "w") as f:
        f.write(page)

    with open(os.path.join(OUT, "404.html"), "w") as f:
        f.write(landing.render_404({"label": LABEL}))

    # ---- directory listing pages (split layout) ---------------------------
    # Walk each source tree and write a self-contained index.html in every
    # directory (INCLUDING the tree root, so /eworkos itself is a browsable
    # listing). The site root's landing page is never touched (we only walk
    # tree roots, never OUT itself).
    if split:
        def write_dir_indexes(troot, tree_prefix):
            for dirpath, dirnames, filenames in os.walk(troot):
                entries = []
                for dn in dirnames:
                    dp = os.path.join(dirpath, dn)
                    try:
                        mt = os.path.getmtime(dp)
                    except OSError:
                        mt = None
                    entries.append({"name": dn, "is_dir": True, "size": None, "mtime": mt})
                for fn in filenames:
                    if fn == "index.html":
                        continue
                    fp = os.path.join(dirpath, fn)
                    try:
                        sz = os.path.getsize(fp); mt = os.path.getmtime(fp)
                    except OSError:
                        sz, mt = None, None
                    entries.append({"name": fn, "is_dir": False, "size": sz, "mtime": mt})
                rel = os.path.relpath(dirpath, OUT).replace(os.sep, "/")
                html = landing.render_dirlisting(
                    {"label": LABEL, "home_href": "/",
                     "source_href": "/" + tree_prefix},
                    rel, entries)
                with open(os.path.join(dirpath, "index.html"), "w") as f:
                    f.write(html)
        for prefix, _ in trees:
            write_dir_indexes(os.path.join(OUT, prefix), prefix)
            print(f"[repo] directory listing pages: /{prefix}/**")

    # ---- root allow-list guard -------------------------------------------
    if split:
        ALLOWED_ROOT = {"index.html", "404.html", "repo.pub", "repo.pub.fpr",
                        "_headers", "_redirects"}
        for prefix, _ in trees:
            ALLOWED_ROOT.add(prefix)
    else:
        ALLOWED_ROOT = {"index.html", "404.html", "repo.pub", "repo.pub.fpr",
                        "dists", "pool", "_headers", "_redirects"}
    extras = sorted(set(os.listdir(OUT)) - ALLOWED_ROOT)
    if extras:
        raise SystemExit("[repo] ERROR: unexpected entries in output root "
                         f"(legacy flat-era cruft?): {', '.join(extras)} — "
                         "remove them or update ALLOWED_ROOT")

    print(f"[repo] done -> {OUT}")
    print(f"[repo] {len(packages)} package(s); layout={'split' if split else 'flat'}; "
          f"arches={ARCHES}; channels={CHANNELS}")


if __name__ == "__main__":
    main()
