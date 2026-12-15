# Repository Layout: apt/Debian vs. EwokOS (`eop`)

Status: research + design. No builder, client, or package was modified.
All claims below are backed by file:line citations or live HTTP probes captured on
2026-12-11. HTTP statuses are the real `curl` results (see Appendix A for the raw
probe log).

The user's concern:
> "源站所有的东西都堆在一起没有分目录" — everything is piled together at the site root,
> no directory separation. And specifically: "arm和x86也分开了吧?" — are ARM and x86 separated?

Short answer up front (evidence in §2/§3):

1. **ARM and x86 ARE separated — exactly the way Debian separates them.** There is a
   **parallel index directory per architecture** under every component:
   `dists/stable/main/binary-x86_64/Packages` vs `dists/stable/main/binary-aarch64/Packages`.
   In the `pool/` the same package is distinguished by an **arch suffix in the filename**
   (`..._x86_64.eop` vs `..._aarch64.eop`). There are **not** separate top-level
   `x86/` and `arm/` site trees — Debian does not do that either, and neither do we.
2. **The repository is NOT actually flat.** The signed metadata lives under
   `dists/` and the artifacts under `pool/` — both directories exist on the live site
   and are correctly populated (§3). What looks "piled up" is (a) a handful of
   **legacy flat-index leftovers** at the root (`repo.json`, `repo.json.sig`,
   `hello-1.0.0.eop`) and (b) **Cloudflare Pages returning a 200 HTML fallback for
   missing paths**, which makes nonexistent files *look* present (§3.3).

---

## 1. The apt standard, stated precisely

### 1.1 What a source is declared as (local ground truth)

`/etc/apt/sources.list:1-4` is only a comment redirecting to deb822 files. The live
declaration is `/etc/apt/sources.list.d/ubuntu.sources`:

```
Types: deb
URIs: http://archive.ubuntu.com/ubuntu
Suites: noble noble-updates noble-backports
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
...
Types: deb
URIs: http://security.ubuntu.com/ubuntu
Suites: noble-security
Components: main universe restricted multiverse
```

and `/etc/apt/sources.list.d/docker.list:1`:
```
deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://mirrors.aliyun.com/docker-ce/linux/ubuntu noble stable
```

`man 5 sources.list` ("THE DEB AND DEB-SRC TYPES: GENERAL FORMAT") states the model
verbatim:

> "The `deb` type references a typical **two-level Debian archive, distribution/component**.
> The distribution is generally a suite name like stable or testing or a codename like
> bookworm ... while component is one of main, contrib, non-free ..."

> `deb [ option1=value1 option2=value2 ] uri suite [component1] [component2] ...`

and the `Architectures (arch)` option:

> "is a multivalue option defining **for which architectures information should be
> downloaded**. If this option isn't set the default is all architectures ..."

Key point: **architecture is a property of the index you fetch, selected by an option/filter
— it is not a separate URI tree.** `docker.list` pins `[arch=amd64]`; the *same*
`https://mirrors.aliyun.com/docker-ce/linux/ubuntu` URI would serve arm64 from a
`binary-arm64/` directory if the host carried it.

### 1.2 apt's local cache names prove the remote tree shape

`ls -la /var/lib/apt/lists/` shows apt's cache filenames, which are mechanically derived
from `URI-host + remote-path` (slashes → underscores). Examples observed:

```
archive.ubuntu.com_ubuntu_dists_noble_main_binary-amd64_Packages
archive.ubuntu.com_ubuntu_dists_noble_universe_binary-amd64_Packages
archive.ubuntu.com_ubuntu_dists_noble_main_i18n_Translation-en
archive.ubuntu.com_ubuntu_dists_noble_main_cnf_Commands-amd64
security.ubuntu.com_ubuntu_dists_noble-security_main_binary-amd64_Packages
mirrors.aliyun.com_docker-ce_linux_ubuntu_dists_noble_stable_binary-amd64_Packages
```

Decoded, the canonical remote shape is:

```
<uri-host>/ubuntu/dists/<suite>/<component>/binary-<arch>/Packages
<uri-host>/ubuntu/dists/<suite>/<component>/i18n/Translation-<lang>
<uri-host>/ubuntu/dists/<suite>/<component>/cnf/Commands-<arch>
```

This is apt's **own** evidence of the standard layout. Note it is `binary-<arch>` *under
each component*, not one tree per architecture.

### 1.3 Live probes — Debian `bookworm` (`https://deb.debian.org/debian/`)

| Path | HTTP | Bytes |
|---|---|---|
| `dists/bookworm/Release` | **200** | 149,266 |
| `dists/bookworm/main/binary-amd64/Packages.gz` | **200** | 12,084,798 |
| `dists/bookworm/main/binary-arm64/Packages.gz` | **200** | 11,940,185 |
| `dists/bookworm/main/binary-i386/Packages.gz` | **200** | 11,927,458 |
| `dists/bookworm/main/binary-arm64/Packages.xz` | **200** | 8,689,464 |
| `dists/bookworm/main/source/Sources.gz` | **200** | 12,729,667 |
| `dists/bookworm/main/Contents-amd64.gz` | **200** | 11,629,145 |
| `dists/bookworm/main/i18n/Translation-en.xz` | **200** | 6,107,304 |
| `pool/main/l/lua5.4/` (dir listing) | **200** | 26,545 |
| `dists/bookworm-updates/Release` | **200** | 53,753 |
| `dists/bookworm-backports/Release` | **200** | 57,782 |
| `dists/bookworm-security/Release` (on deb.debian.org) | **404** | 300 |

`bookworm/Release` header fields confirm the semantics:
```
Suite: oldstable
Codename: bookworm
Architectures: all amd64 arm64 armel armhf i386 mips64el mipsel ppc64el s390x
Components: main contrib non-free-firmware non-free
```

The **security suite is a separate URI host** (`security.debian.org/debian-security`),
not a subdirectory of the main archive: `https://security.debian.org/debian-security/dists/bookworm-security/Release` → **200**, 33,120 bytes. This is why the local apt cache has
`security.ubuntu.com_...` as a *different* cache prefix from `archive.ubuntu.com_...`.

### 1.4 Live probes — Ubuntu `noble` (`https://archive.ubuntu.com/ubuntu/`)

| Path | HTTP | Bytes |
|---|---|---|
| `dists/noble/Release` | **200** | 254,968 |
| `dists/noble/main/binary-amd64/Packages.gz` | **200** | 1,808,488 |
| `dists/noble/main/binary-arm64/Packages.gz` (on archive host) | **404** | 281 |
| `dists/noble/main/source/Sources.gz` | **200** | 1,713,100 |
| `dists/noble/Contents-amd64.gz` (suite root) | **200** | 51,301,092 |
| `dists/noble/main/i18n/Translation-en.gz` | **200** | 721,109 |

`noble/Release`: `Architectures: amd64 arm64 armhf i386 ppc64el riscv64 s390x`,
`Components: main restricted universe multiverse`.

**Important nuance:** `archive.ubuntu.com` does **not** carry `binary-arm64`. Ubuntu's
non-amd64/i386 ports live on a *different host*: `https://ports.ubuntu.com/ubuntu-ports/dists/noble/main/binary-arm64/Packages.gz` → **200**, 1,775,784 bytes. So arm64 *is*
separated from amd64 — here it is separated by *host* (`archive` vs `ports`) as well as
by `binary-arm64/`. Debian keeps all arches on one host under parallel `binary-<arch>/`
dirs.

### 1.5 The canonical tree (synthesized from the probes)

```
<uri-root>/                         e.g. https://deb.debian.org/debian
├── dists/
│   └── <suite>/                    bookworm, bookworm-updates, bookworm-security, noble …
│       ├── InRelease               clearsigned, primary form
│       ├── Release                 plain metadata + SHA256/SHA512/MD5 sums of every index
│       ├── Release.gpg             detached signature
│       ├── Contents-<arch>.gz      file→package map (suite root on Ubuntu); or per-comp on Debian
│       └── <component>/            main, contrib, non-free, universe, restricted …
│           ├── binary-<arch>/      ONE PER ARCHITECTURE — this is the arch separator
│           │   ├── Packages         package index (also .gz, .xz)
│           │   └── by-hash/SHA256/<hex>   immutable content-addressed copies
│           ├── source/
│           │   └── Sources(.gz/.xz) deb-src index
│           ├── Contents-<arch>(.gz) (Debian places Contents per-component here)
│           └── i18n/
│               └── Translation-<lang>(.xz/.gz)
└── pool/                           ARTIFACTS, independent of dists/
    └── <component>/
        └── <first-letter>/         l, h, …
            └── <source-name>/      lua5.4, hello …
                ├── <name>_<ver>_<arch>.deb
                ├── <name>_<ver>_all.deb
                └── <name>_<ver>.orig.tar.gz / .debian.tar.xz / .dsc   (source)
```

Verbatim evidence for each level:

- **Suite level**: `dists/bookworm/` directory listing (Apache autoindex) contains only
  `ChangeLog`, `InRelease`, `Release`, `Release.gpg`, and the component dirs `contrib/`,
  `main/`, `non-free-firmware/`, `non-free/`.
- **Component level**: those component dirs exist; `Release` lists e.g.
  `main/binary-amd64/Packages`, `main/binary-arm64/Packages`, `main/source/Sources`.
- **binary-<arch> level**: `main/binary-amd64/Packages.gz` (200) and
  `main/binary-arm64/Packages.gz` (200) are *siblings* — one dir per architecture.
- **by-hash**: `Release` announces `Acquire-By-Hash: yes` is standard; content-addressed
  copies live at `<index-dir>/by-hash/SHA256/<hash>` (a deliberately wrong hash returns
  404, confirming they are hash-named files).
- **source/**: `dists/bookworm/main/source/Sources.gz` → 200 (12.7 MB).
- **Contents-<arch>**: Debian serves **per component** at `main/Contents-amd64.gz` (200)
  and also advertises `contrib/Contents-amd64`; Ubuntu serves a **merged** one at the
  suite root `dists/noble/Contents-amd64.gz` (200). Both are valid apt layouts.
- **i18n**: `dists/bookworm/main/i18n/Translation-en.xz` → 200 (plain and `.bz2` 404;
  only the compressed forms are published). Ubuntu: `main/i18n/Translation-en.gz` → 200.
- **pool**: `https://deb.debian.org/debian/pool/main/l/lua5.4/` listing (200) shows the
  per-arch artifacts of a single source package side-by-side:
  `liblua5.4-0_5.4.4-3+deb12u1_amd64.deb`, `..._arm64.deb`, `..._armel.deb`,
  `..._armhf.deb`, `..._i386.deb`, `..._mips64el.deb`, `..._ppc64el.deb`, `..._s390x.deb`.
  One directory per *source/name*, one *file* per architecture.
- **Root level**: `https://deb.debian.org/debian/` listing is essentially just
  `README*`, `dists/`, `doc/`, `indices/`, `pool/`, `project/`, `tools/` — **almost
  nothing but the two big trees plus a plain directory index.** There is no per-package
  file and no JSON at the archive root.

### 1.6 Naming conventions

- `.deb` filename: `<package>_<version>_<architecture>.deb` — e.g.
  `liblua5.4-0_5.4.4-3+deb12u1_amd64.deb`. The `<architecture>` token is the literal
  Debian arch (`amd64`, `arm64`, `armhf`, `all`, …) or `all` for arch-independent packages.
- Index dir token: `binary-<architecture>` (`binary-amd64`, `binary-arm64`, …).
- Source index dir: `source/`; source file: `<name>_<upstreamver>.orig.tar.*` plus a `.dsc`
  that names the concrete version (e.g. `lua5.4_5.4.7-1.dsc`).

### 1.7 How architectures are separated — the crux

- **In `dists/`: by parallel sibling directories** `binary-amd64/` and `binary-arm64/`
  under each component. apt downloads only the one matching the host (or those selected
  by `[arch=…]`). There is **no** `x86/` vs `arm/` top-level split.
- **In `pool/`: by the `_<arch>` filename suffix**, in the *same* directory. All arches of
  a source package are co-located under `pool/<comp>/<letter>/<name>/`.
- **Architecture-independent packages (`Architecture: all`)**: a *single* `_all.deb`
  lives in the pool, and its *stanza is repeated* in every `binary-<arch>/Packages`
  index — so one artifact serves all arches. It is not duplicated into per-arch trees.

---

## 2. Side-by-side: apt standard vs. our `eop` repo

Our builder is `/root/ewo/repo/make-repo.py`; its own docstring declares the layout at
`make-repo.py:8-16`. The client is `/root/ewo/projects/epkg/ept_main.c`.

| Aspect | apt/Debian (evidence) | our `eop` repo (evidence) | Same? | Why |
|---|---|---|---|---|
| Signed metadata tree | `dists/<suite>/…` (§1.5) | `dists/<channel>/…`, `make-repo.py:438` | **same** | 1:1 |
| Suite/channel name | `bookworm`, `bookworm-updates`, `noble` | channel e.g. `stable`, env `CHANNELS` `make-repo.py:184` | **same concept** | suite==channel |
| Release + signatures | `InRelease`, `Release`, `Release.gpg` | `InRelease`, `Release`, `Release.gpg` (`make-repo.py:570-580`) | **same** | verified live: `/dists/stable/InRelease` 200 PGP, `/dists/stable/Release.gpg` 200 |
| Per-component dir | `main/`, `contrib/` … | `main/`, `contrib/` (env `COMPONENTS` `make-repo.py:185`) | **same** | |
| **Arch separation (index)** | `main/binary-amd64/` **and** `main/binary-arm64/` (parallel siblings) | `main/binary-x86_64/` **and** `main/binary-aarch64/` (parallel siblings, `make-repo.py:444`) | **same** | arch token spelling differs (`amd64`↔`x86_64`, `arm64`↔`aarch64`) |
| Binary index file | `binary-<arch>/Packages(.gz)` | `binary-<arch>/Packages` + `Packages.gz` (`make-repo.py:469-474`) | **same** | our index is JSON, not deb822 |
| Source index | `source/Sources(.gz/.xz)` | `source/Sources` + `Sources.gz` (`make-repo.py:479-487`) | **same** | JSON body |
| by-hash | `<index-dir>/by-hash/SHA256/<hash>` | `<index-dir>/by-hash/SHA256/<hash>` (`make-repo.py:541-547`) | **same** | live: `Release` has `Acquire-By-Hash: yes` |
| Contents | Debian: per-comp `main/Contents-<arch>.gz`; Ubuntu: root `Contents-<arch>.gz` | suite root `dists/<ch>/Contents-<arch>` (uncompressed), `make-repo.py:492-504` | **Ubuntu-style**, uncompressed | client reads `Contents-<arch>` at suite root (`ept_main.c:679`) |
| i18n | `<comp>/i18n/Translation-<lang>(.xz/.gz)` | suite-level `dists/<ch>/i18n/Translation-<lang>` (JSON, uncompressed), `make-repo.py:515-521` | **different location** | client expects suite-level `i18n/Translation-<lang>` (`ept_main.c:694`) — builder matches *client*, not Debian |
| Pool path | `pool/<comp>/<letter>/<name>/` | `pool/<comp>/<letter>/<name>/` (`make-repo.py:310`) | **same** | |
| Artifact per arch | `<name>_<ver>_<arch>.deb` | `<name>_<ver>_<arch>.eop` (`make-repo.py:312`) | **same shape** | `.eop` instead of `.deb`; live `pool/main/l/lua/lua_5.4.7_x86_64.eop` 200 |
| `Architecture: all` | one `_all` file in pool, stanza in every arch index | `_all` token in pool, stanza written into every arch index (`make-repo.py:285-289,390`) | **same** | live `/tmp/public7/pool/contrib/h/hello/hello_1.0.0_all.eop` |
| Keyring | fetched/installed out of band (`Signed-By:` path) | **`repo.pub` at site root** (`make-repo.py:583-584`), client reads `/etc/epkg/repo.pub` (`ept_main.c:46`) | **different** | apt never fetches its key via the archive URI; we host `repo.pub` beside `index.html` |
| Landing page | plain Apache autoindex (or none) | generated `index.html` (`make-repo.py:588-608`) | **extra** | static-host nicety |
| Legacy flat index | — (apt has no such thing) | optional `repo.json` + `repo.json.sig` fallback (`ept_main.c:493-514`) | **extra/legacy** | see §3 |

### 2.1 Are ARM and x86 separated? (direct answer from evidence)

**Yes — two independent, evidence-backed separations, both identical in kind to Debian:**

1. **Index separation (per architecture directory).**
   `dists/stable/main/binary-x86_64/Packages` and
   `dists/stable/main/binary-aarch64/Packages` are distinct sibling directories under the
   **same** component. Confirmed on disk (`find /tmp/public7` lists both
   `.../main/binary-aarch64/Packages` and `.../main/binary-x86_64/Packages`) and live
   (both `/dists/stable/main/binary-x86_64/Packages` and `.../binary-aarch64/Packages`
   return 200). `Release` advertises `Architectures: x86_64 aarch64`.
   The client fetches only `"%s/binary-%s/Packages"` for its own `EPT_ARCH`
   (`ept_main.c:620`, arch defined `ept_main.c:59-71`).

2. **Artifact separation (per architecture filename).**
   The same package name in one pool directory has arch-suffixed files:
   `pool/main/l/lua/lua_5.4.7_x86_64.eop` vs `pool/main/l/lua/lua_5.4.7_aarch64.eop`.
   Confirmed on disk (`find /tmp/public7/pool/...`) and live (the x86_64 Packages stanza
   `"url": ".../lua_5.4.7_x86_64.eop"`, the aarch64 stanza `"url": ".../lua_5.4.7_aarch64.eop"`).

**What we do NOT do (and Debian does not either):** there is no top-level `x86/` vs
`arm/` site tree. Debian keeps every arch under the same `dists/<suite>/<comp>/` using
`binary-<arch>/`, and co-locates pool artifacts by name with an `_<arch>` suffix. Ours is
the same shape. So the user's expectation — "arm and x86 should be separated" — **is
already satisfied**; it is just not separated at the *top* of the site.

---

## 3. Assessment of our current root-level clutter

### 3.1 What is actually at the live root

Live probes of `https://eop.fanqie.mom/` (raw log in Appendix A):

| URL | Status | Bytes | Content-Type | Verdict |
|---|---|---|---|---|
| `/` | 200 | 1561 | text/html | landing page (real) |
| `/index.html` | 200 | 1561 | text/html | landing page (real, `make-repo.py:607`) |
| `/repo.pub` | 200 | 663 | application/x-mspublisher | keyring (real, `make-repo.py:583`) |
| `/repo.json` | 200 | 582 | application/json | **legacy flat index (real file)** |
| `/repo.json.sig` | 200 | 1561 | text/html | **PHANTOM (HTML fallback, not a signature)** |
| `/hello-1.0.0.eop` | 200 | 3072 | application/octet-stream | **legacy flat artifact (real file)** |
| `/lua_5.4.7_x86_64.eop` | 200 | 1561 | text/html | **PHANTOM** |
| `/lua-5.4.7.eop` | 200 | 1561 | text/html | **PHANTOM** |

`/dists/` and `/pool/` both exist and are correctly populated (e.g.
`/dists/stable/Release` 200/1662 real; `/dists/stable/main/binary-x86_64/Packages` 200
real; `/pool/main/l/lua/lua_5.4.7_x86_64.eop` 200 real). **So the site is a real
`dists/`+`pool/` archive, not a flat pile.**

The actual root clutter is small and is **legacy flat-index compatibility**, not the
current design:

- **`/repo.json` (582 B)** is a *real* legacy flat index. Its body lists only two
  packages: `hello 1.0.0` → `https://eop.fanqie.mom/hello-1.0.0.eop` and
  `lua 5.4.7` → `https://eop.fanqie.mom/lua-5.4.7.eop`.
- **`/hello-1.0.0.eop` (3072 B, real)** is the flat artifact that `repo.json` points at.
- **`/repo.json.sig` is not real** — Cloudflare serves the 1561-byte HTML fallback for it,
  so the legacy signature is *missing* (old clients would refuse to update via legacy
  path — they fall through to the signed `dists/` path instead, `ept_main.c:493-514`,
  `569`).
- **`/lua-5.4.7.eop` is not real** — `repo.json` references it but the host 404-falls-back
  to HTML. (The live Packages index instead points at `pool/main/l/lua/lua_5.4.7_*.eop`,
  which is correct.)

These root files are exactly the *legacy* artifacts the client still knows how to fall
back to when a repo has **no** `dists/` tree (`ept_main.c:17-18, 493-514, 569`). On a
repo that *does* have `dists/`, this fallback is never used, so on `eop.fanqie.mom` they
are **cruft**, kept at most for very old devices that pre-date the `dists/` layout.

### 3.2 What apt's own site does at the root

Debian's archive root (`https://deb.debian.org/debian/` listing) contains **no package
files and no JSON** — only `README*`, `dists/`, `doc/`, `indices/`, `pool/`, `project/`,
`tools/`, i.e. the two big trees plus docs. A fresh Ubuntu mirror root is the same:
`dists/`, `pool/`, `indices/`, `project/`, `ls-lR.gz`, `README`. The "index" at the root
is either Apache's plain autoindex or nothing. **apt never places per-package artifacts,
keys, or index manifests at the site root.** Our `repo.pub` at root is already a
divergence (see §4.3), and `repo.json`/`hello-1.0.0.eop` are extra legacy cruft.

### 3.3 The Cloudflare 200-HTML-fallback trap

Both `/repo.json.sig` and `/lua_5.4.7_x86_64.eop` return **200 with 1561 bytes of
`text/html`** — the same length as the real `/index.html`. This is Cloudflare Pages
serving the landing page as a catch-all for any missing path. Consequences:

- A browser or naive checker sees "200 OK" and concludes every path exists, which is
  precisely why the root *looks* "all piled up / all present."
- The client already defends against this: `http_get` notes the fallback
  (`ept_main.c:117-121`), `cached_index` rejects bodies starting with `<`
  (`ept_main.c:379`), by-hash bytes are hash-checked not just status-checked
  (`ept_main.c:458-464`), and `cmd_update` rejects non-`-----BEGIN…` InRelease / non-`SHA256:`
  Release (`ept_main.c:544, 565`). So the client is safe — but operators and users are
  misled, and a *missing* index would silently look "present" until it fails a hash check.

---

## 4. Recommended structure

### 4.1 Recommended tree (final)

```
eop.fanqie.mom/
├── index.html                     landing page (keep)
├── repo.pub                       keyring (keep at root — client fetches <base>/repo.pub)
├── dists/
│   └── <channel>/                 stable, testing …
│       ├── InRelease              clearsigned  ── MUST NOT CHANGE
│       ├── Release                signed by InRelease/Release.gpg ── MUST NOT CHANGE
│       ├── Release.gpg            ── MUST NOT CHANGE
│       ├── Contents-<arch>        client reads at suite root (ept_main.c:679)
│       ├── i18n/Translation-<lang> client reads at suite root (ept_main.c:694)
│       └── <component>/
│           ├── binary-<arch>/     ── MUST NOT CHANGE (arch separator)
│           │   ├── Packages
│           │   ├── Packages.gz
│           │   └── by-hash/SHA256/<hex>
│           └── source/Sources(.gz)
└── pool/
    └── <component>/<letter>/<name>/<name>_<ver>_<arch>.eop   ── MUST NOT CHANGE
```

### 4.2 Rationale per level

- **`dists/` vs `pool/`** — the single most important separation in apt: *metadata* is
  versioned per suite and signed; *artifacts* are immutable and shared by every suite/arch.
  Splitting them lets a Release re-sign without re-uploading a single `.eop`, and lets one
  `.eop` serve many channels. This is the core of the user's complaint fixed — and we
  already do it.
- **`dists/<channel>/`** — one signed Release per channel. Adding a `testing` channel is a
  new directory, zero client change (`CHANNELS`, `make-repo.py:184`).
- **`<component>/binary-<arch>/`** — the arch separator. Parallel siblings, never a
  `x86/`-vs-`arm/` top-level tree, because apt addresses indexes by
  `suite → component → binary-arch` and filters by host arch. Matches Debian (§1.7).
- **`by-hash/`** — atomic mirroring: a client can fetch an index by content hash so a
  mid-update mirror can't hand it mismatched bytes. Client honours it via
  `Acquire-By-Hash: yes` (`ept_main.c:591-595`, `447-468`).
- **`source/`** — enables `ept source`/`deb-src`-style flows. Client reads `source/Sources`
  (`ept_main.c:634`).
- **`pool/<comp>/<letter>/<name>/`** — scales to tens of thousands of packages without a
  flat directory; the first-letter split keeps directory entry counts sane; per-name
  directory makes it obvious where a package's files live. Matches Debian's pool layout.
- **`_<arch>` filename suffix** — the artifact-level arch separator. `all` for
  arch-independent packages, repeated in every `binary-<arch>/Packages`.

### 4.3 MUST-NOT-CHANGE list (client `ept` depends on these exact paths)

Changing any of these breaks `ept update` / install on deployed devices:

| Path | Client dependency |
|---|---|
| `<base>/dists/<ch>/InRelease` | `ept_main.c:540` (preferred) |
| `<base>/dists/<ch>/Release` + `Release.gpg`/`Release.sig` | `ept_main.c:560, 571, 576` |
| `<base>/dists/<ch>/<comp>/binary-<arch>/Packages` | `ept_main.c:620` (arch = `EPT_ARCH`, `59-71`) |
| `<base>/dists/<ch>/<comp>/binary-<arch>/Packages.gz` | `ept_main.c:418-444` (preferred compressed form) |
| `<index-dir>/by-hash/SHA256/<hash>` | `ept_main.c:447-468` |
| `<base>/dists/<ch>/<comp>/source/Sources(.gz)` | `ept_main.c:634` |
| `<base>/dists/<ch>/Contents-<arch>` (suite root) | `ept_main.c:679` |
| `<base>/dists/<ch>/i18n/Translation-<lang>` (suite root) | `ept_main.c:690-702` |
| `<base>/repo.pub` | `ept_main.c:46` (`/etc/epkg/repo.pub` provisioned from here) |
| `Release` field `Components:` | `ept_main.c:588` (drives which components are fetched) |
| `Release` field `Acquire-By-Hash: yes` | `ept_main.c:591-595` |
| Each Packages stanza's `url` (absolute `pool/...`) | `ept_main.c:976, 984` |
| `<base>/repo.json` + `/repo.json.sig` | legacy fallback only, `ept_main.c:493-514` |

Note two **intentional divergences** to *document, not "fix"*:
- **i18n is suite-level** (`dists/<ch>/i18n/`), whereas Debian puts it per-component.
  The client reads suite-level; changing to per-component would break it.
- **Contents is suite-root and uncompressed**, matching Ubuntu (not Debian's per-component).
  Client reads suite root; keep.

### 4.4 Should we add a level (e.g. `pub/`, `keys/`)?

- **`pub/` or `keys/` for the keyring: NO — not worth it.** The client fetches
  `<base>/repo.pub` (`ept_main.c:46`) and provisioning copies it to `/etc/epkg/repo.pub`.
  Moving it means changing (a) the builder export path (`make-repo.py:583`), (b) every
  install/provisioning script that fetches it, and (c) the docs — for zero functional gain.
  apt also does not serve its keyring *through* the archive URI at all (it uses
  `Signed-By:` out of band). A `keys/` directory would be cosmetic only. **Recommendation:
  keep `repo.pub` at root; do not introduce `pub/`.**
- **Splitting `pool/` further (e.g. `pool/<comp>/<letter>/<name>/<ver>/`): NO.** One dir
  per name is already Debian's convention and is what tools expect.
- **Per-component i18n/Contents: NO.** Would diverge from the client for no benefit.

So: **the recommended structure is essentially the current `dists/`+`pool/` layout with
the legacy root cruft retired and the HTML-fallback masking fixed.** No new level is
worth its client/compat cost.

---

## 5. Ordered migration plan (with risk)

Goal: keep every deployed device working while cleaning the root and removing the
"everything is present because it's all HTML-fallback 200" illusion. **Do the
lowest-risk, highest-clarity steps first; never remove the legacy fallback before the
last old device is upgraded.**

| # | Step | Risk | What breaks / how to avoid |
|---|---|---|---|
| 0 | **Inventory devices**: count deployed `ept` versions that predate the `dists/` layout (i.e. that would hit `do_update_legacy`, `ept_main.c:493-514`). | none | No change made. Gate all removal steps on this being zero (or accept those devices stop updating). |
| 1 | **Fix the HTML fallback**: configure Cloudflare Pages to return a real 404 for unknown paths (custom `404.html` + `_redirects` rule, or stop serving the landing page as catch-all). | very low | Client already tolerates HTML, so nothing breaks; this only makes missing files honestly 404 and repairs the "phantom present" illusion. Verify `/repo.json.sig` and a bogus `.eop` now return 404. |
| 2 | **Regenerate the signed `dists/` tree** (already the live source of truth) and confirm `Release` lists only real files. Confirm `/dists/stable/Release` + `/InRelease` verify with `repo.pub`. | very low | Read-only verification; no client impact. |
| 3 | **Stop writing legacy root artifacts** in the publisher: stop emitting `repo.json`, `repo.json.sig`, `hello-1.0.0.eop` (these are produced by an **older** publisher path, not `make-repo.py` — today's builder never emits them; they are stale uploads). Keep the files in place for a compatibility window. | low | Nothing new breaks; modern clients never read them (they use `dists/`). |
| 4 | **Delete legacy root files** (`/repo.json`, `/repo.json.sig`, `/hello-1.0.0.eop`, and the orphan `/lua-5.4.7.eop` reference) **only after** step 0 shows no pre-`dists/` devices remain. | medium | Old `ept` with no `dists/` support would fall back to `repo.json` (`ept_main.c:569`) and fail. Mitigation: ship a firmware/`ept` that uses `dists/` first (all current builds do), or leave a deprecation notice one release before removal. |
| 5 | **Keep `repo.pub` at root**; do **not** add `pub/`/`keys/`. If future hardening wants multiple keys, add a second file (`repo.pub` stays the default) rather than a directory. | none/avoided | Changing the key URL would break provisioning (`ept_main.c:46`). Not recommended. |
| 6 | **Document the two intentional divergences** (suite-level `i18n/`, suite-root uncompressed `Contents-<arch>`) in the repo README so nobody "helpfully" moves them to per-component and breaks `ept`. | none | Documentation only. |

Migration is **non-destructive by default**: steps 0–3 and 6 are safe to do immediately;
only step 4 (physical deletion) has a compatibility bite and is gated on the device
inventory from step 0.

---

## Appendix A — raw live probe log (2026-12-11)

```
# Debian bookworm
200 149266     https://deb.debian.org/debian/dists/bookworm/Release
200 12084798   https://deb.debian.org/debian/dists/bookworm/main/binary-amd64/Packages.gz
200 11940185   https://deb.debian.org/debian/dists/bookworm/main/binary-arm64/Packages.gz
200 11927458   https://deb.debian.org/debian/dists/bookworm/main/binary-i386/Packages.gz
200 12729667   https://deb.debian.org/debian/dists/bookworm/main/source/Sources.gz
200 8689464    https://deb.debian.org/debian/dists/bookworm/main/binary-arm64/Packages.xz
200 11629145   https://deb.debian.org/debian/dists/bookworm/main/Contents-amd64.gz
404 300        https://deb.debian.org/debian/dists/bookworm/Contents-amd64.gz
200 6107304    https://deb.debian.org/debian/dists/bookworm/main/i18n/Translation-en.xz
404 300        https://deb.debian.org/debian/dists/bookworm/main/i18n/Translation-en
404 300        https://deb.debian.org/debian/dists/bookworm/i18n/Translation-en.gz
200 26545      https://deb.debian.org/debian/pool/main/l/lua5.4/         (dir listing)
200 53753      https://deb.debian.org/debian/dists/bookworm-updates/Release
200 57782      https://deb.debian.org/debian/dists/bookworm-backports/Release
404 300        https://deb.debian.org/debian/dists/bookworm-security/Release
200 33120      https://security.debian.org/debian-security/dists/bookworm-security/Release
404 300        https://deb.debian.org/debian/dists/bookworm/main/binary-arm64/by-hash/SHA256/<bogus>

# Ubuntu noble
200 254968     https://archive.ubuntu.com/ubuntu/dists/noble/Release
200 1808488    https://archive.ubuntu.com/ubuntu/dists/noble/main/binary-amd64/Packages.gz
404 281        https://archive.ubuntu.com/ubuntu/dists/noble/main/binary-arm64/Packages.gz
200 1775784    https://ports.ubuntu.com/ubuntu-ports/dists/noble/main/binary-arm64/Packages.gz
200 1713100    https://archive.ubuntu.com/ubuntu/dists/noble/main/source/Sources.gz
200 51301092   https://archive.ubuntu.com/ubuntu/dists/noble/Contents-amd64.gz
404 281        https://archive.ubuntu.com/ubuntu/dists/noble/main/Contents-amd64.gz
200 721109     https://archive.ubuntu.com/ubuntu/dists/noble/main/i18n/Translation-en.gz

# our live site  https://eop.fanqie.mom
200 html 1561  /
200 html 1561  /index.html
200 json 582   /repo.json                      (real legacy flat index)
200 html 1561  /repo.json.sig                  PHANTOM
200 octet 3072 /hello-1.0.0.eop                (real)
200 html 1561  /lua_5.4.7_x86_64.eop           PHANTOM
200 html 1561  /lua-5.4.7.eop                  PHANTOM
200 663        /repo.pub                       (real keyring)
200 1662       /dists/stable/Release           (real, signed)
200 2199 PGP   /dists/stable/InRelease         (real, clearsigned)
200 488        /dists/stable/Release.gpg
200            /dists/stable/main/binary-x86_64/Packages
200            /dists/stable/main/binary-aarch64/Packages
200            /pool/main/l/lua/lua_5.4.7_x86_64.eop
200 html 1561  /dists/  /dists/stable/  /keys/  /pub/   (all fallback)
```
