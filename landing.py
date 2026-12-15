#!/usr/bin/env python3
"""landing.py — render the static landing page for an EwokOS package repository.

The whole page is produced as ONE self-contained HTML string: no external CSS,
JS, fonts or analytics, and every piece of package/manifest data is escaped.
The page is fully readable with JavaScript disabled; the filter box, arch tabs
and copy-to-clipboard buttons are pure progressive enhancement.

Public API:
    render(meta, packages) -> str      landing page (index.html)
    render_404(meta) -> str            not-found page (404.html)
    render_dirlisting(meta, relpath, entries) -> str
                                       Apache/nginx-style directory index page

    meta: {
        "base":       "https://eop.eworkos.cc/eworkos",
        "label":      "EwokOS",
        "origin":     "EwokOS",           # optional
        "version":    "1.0",              # optional
        "channels":   ["stable", ...],
        "components": ["main", "contrib", ...],
        "arches":     ["x86_64", "aarch64", ...],
    }

    packages: list of dicts, each:
        {
          "name", "version", "architecture", "description",
          "channel", "component", "size", "sha256",
          "url", "installed_size", ...     # extra keys ignored
        }
"""
import html

_ESC = html.escape


def _h(v):
    """Escape a scalar for HTML text / attribute context."""
    return _ESC("" if v is None else str(v), quote=True)


def _human_size(n):
    try:
        n = int(n)
    except (TypeError, ValueError):
        return "—"
    if n < 0:
        return "—"
    if n < 1024:
        return "%d B" % n
    for unit in ("KB", "MB", "GB", "TB"):
        n /= 1024.0
        if n < 1024 or unit == "TB":
            return "%s %s" % (("%.1f" % n).rstrip("0").rstrip("."), unit)
    return "—"


def _description_cells(desc):
    """Split a Debian-style description into a one-line synopsis plus the
    extended part, both escaped. Empty descriptions get a muted dash."""
    text = "" if desc is None else str(desc)
    lines = [ln.strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if ln]
    if not lines:
        return '<span class="dim">No description.</span>'
    out = '<span class="desc-main">%s</span>' % _h(lines[0])
    ext = " ".join(lines[1:])
    if ext:
        out += '<span class="desc-ext">%s</span>' % _h(ext)
    return out


def _arch_label(arches):
    """Badge text for the set of arches a package ships for."""
    if not arches:
        return "all"
    if len(arches) == 1:
        return arches[0]
    if all(a == "all" for a in arches):
        return "all"
    if len(arches) == 2:
        return " + ".join(arches)
    return "%d arches" % len(arches)


def _size_label(sizes, fallback):
    sizes = sorted(set(sizes))
    if not sizes:
        return _human_size(fallback)
    if len(sizes) == 1:
        return _human_size(sizes[0])
    return "%s–%s" % (_human_size(sizes[0]), _human_size(sizes[-1]))


def _row(group):
    """One table row for an aggregated package group."""
    name = group["name"]
    ver = group["version"]
    comp = group["component"]
    chan = group["channel"]
    arches = group["arches"]
    label = _arch_label(arches)
    # A row with concrete per-arch builds is filtered by those tokens; an
    # arch-independent row (single 'all') matches every tab only via ''.
    data_arch = " ".join(arches) if not (len(arches) == 1 and arches[0] == "all") else "all"
    size = _size_label(group["sizes"], group.get("size"))
    desc = group["description"]
    search = " ".join(str(x) for x in (name, ver, comp, chan, desc,
                                       " ".join(arches))).lower()
    shas = group["shas"]
    size_title = ("sha256: " + shas[0]) if len(shas) == 1 and shas[0] else (
        "multiple artifacts" if shas else "")
    return (
        '<tr class="pkg" data-arch="%s" data-search="%s">'
        '<td class="c-name" data-label="Package"><span class="pname">%s</span></td>'
        '<td class="c-ver" data-label="Version"><span class="mono">%s</span></td>'
        '<td class="c-arch" data-label="Arch"><span class="badge">%s</span></td>'
        '<td class="c-comp" data-label="Component">%s</td>'
        '<td class="c-channel" data-label="Channel">%s</td>'
        '<td class="c-size" data-label="Size"><span class="mono num" title="%s">%s</span></td>'
        '<td class="c-desc" data-label="Description">%s</td>'
        '</tr>'
    ) % (
        _h(data_arch), _h(search), _h(name), _h(ver), _h(label), _h(comp),
        _h(chan), _h(size_title), _h(size), _description_cells(desc),
    )


def _group(packages):
    """Fold the per-arch index entries into one row per (channel, component,
    name, version). Arches are combined into a badge, identical artifacts
    collapse naturally, and per-arch sizes show as a range. This keeps the
    table dense and honest as the repository grows to hundreds of packages."""
    order = []
    groups = {}
    for p in packages:
        arch = str(p.get("architecture", "") or "all")
        key = (str(p.get("channel", "")), str(p.get("component", "")),
               str(p.get("name", "")), str(p.get("version", "")))
        g = groups.get(key)
        if g is None:
            g = {
                "name": p.get("name", ""), "version": p.get("version", ""),
                "component": p.get("component", ""), "channel": p.get("channel", ""),
                "description": p.get("description", ""),
                "arches": [], "sizes": [], "shas": [],
                "size": p.get("size", 0),
            }
            groups[key] = g
            order.append(g)
        if arch not in g["arches"]:
            g["arches"].append(arch)
        try:
            g["sizes"].append(int(p.get("size", 0)))
        except (TypeError, ValueError):
            pass
        if p.get("sha256") and str(p.get("sha256")) not in g["shas"]:
            g["shas"].append(str(p.get("sha256")))
    return order


def _arch_tabs(arches):
    tabs = ['<button type="button" class="tab" data-arch="" '
            'aria-pressed="true">All</button>']
    for a in arches:
        tabs.append('<button type="button" class="tab" data-arch="%s" '
                    'aria-pressed="false">%s</button>' % (_h(a), _h(a)))
    return "".join(tabs)


def _facts(items):
    """A quiet horizontal spec strip: (number, label) pairs."""
    cells = []
    for i, (n, label) in enumerate(items):
        cells.append('<li%s><span class="num">%s</span> %s</li>'
                     % (' class="first"' if i == 0 else "", _h(n), _h(label)))
    return '<ul class="facts">%s</ul>' % "".join(cells)


# --------------------------------------------------------------------------- #
# Template.  %%TOKEN%% markers are replaced with already-escaped fragments.
# --------------------------------------------------------------------------- #
_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fafbfa" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f1211" media="(prefers-color-scheme: dark)">
<meta name="description" content="%%LABEL%% — a signed package repository for EwokOS.">
<title>%%TITLE%%</title>
<script>document.documentElement.classList.add('js');</script>
<style>
:root{
  --bg:#fafbfa; --bg-elev:#ffffff; --bg-subtle:#f2f4f2;
  --text:#191c1a; --text-2:#565e5a; --text-3:#666d69;
  --border:#e7eae7; --border-strong:#d6dad7;
  --accent:#1f6b4f; --accent-strong:#185741; --accent-fg:#ffffff;
  --accent-soft:#e8f1ec;
  --code-bg:#f5f7f5; --code-border:#e2e6e3;
  --radius:6px; --wrap:1040px;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  --sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0f1211; --bg-elev:#171b19; --bg-subtle:#1b211e;
    --text:#e9ece9; --text-2:#a6aeaa; --text-3:#8b938e;
    --border:#242b27; --border-strong:#333b36;
    --accent:#68cf9f; --accent-strong:#8fe0b8; --accent-fg:#07251a;
    --accent-soft:rgba(104,207,159,.13);
    --code-bg:#121614; --code-border:#242b27;
  }
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font-family:var(--sans);
  font-size:16px;line-height:1.65;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
img,svg{display:block}
a{color:var(--accent-strong);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:.16em;text-decoration-thickness:1px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:3px}
.wrap{max-width:var(--wrap);margin:0 auto;padding:0 clamp(18px,5vw,32px)}
.mono{font-family:var(--mono);font-variant-numeric:tabular-nums}
.dim{color:var(--text-2)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;
  clip:rect(0 0 0 0);white-space:nowrap;border:0}
html:not(.js) .js-only{display:none!important}
.skip{position:absolute;left:10px;top:-48px;z-index:60;background:var(--accent);
  color:var(--accent-fg);padding:.5rem .8rem;border-radius:5px;transition:top .15s}
.skip:focus{top:10px}
/* header */
.site-header{border-bottom:1px solid var(--border);background:var(--bg)}
.nav{display:flex;align-items:center;justify-content:space-between;height:58px;gap:1rem}
.brand{display:flex;align-items:center;gap:.55rem;font-weight:650;color:var(--text);
  letter-spacing:-.01em;font-size:.98rem}
.brand:hover{text-decoration:none}
.brand .mark{width:20px;height:20px;color:var(--accent)}
.navlinks{display:flex;gap:1.4rem;font-size:.9rem}
.navlinks a{color:var(--text-2)}
.navlinks a:hover{color:var(--text);text-decoration:none}
@media (max-width:480px){.navlinks{gap:.9rem;font-size:.82rem}}
/* hero */
.hero{padding:clamp(44px,8vw,92px) 0 clamp(30px,5vw,52px)}
h1{margin:0;font-size:clamp(2rem,5.2vw,3rem);line-height:1.06;
  letter-spacing:-.028em;font-weight:680}
.lede{margin:1.15rem 0 0;max-width:56ch;font-size:clamp(1rem,1.9vw,1.12rem);
  color:var(--text-2)}
.facts{list-style:none;display:flex;flex-wrap:wrap;align-items:baseline;gap:0;
  margin:1.9rem 0 0;padding:0;font-size:.9rem;color:var(--text-2)}
.facts li{display:flex;align-items:baseline;gap:.4rem;padding:0 1.15rem;
  border-left:1px solid var(--border)}
.facts li.first{padding-left:0;border-left:0}
.facts .num{font-family:var(--mono);font-weight:600;font-size:1.05rem;color:var(--text);
  letter-spacing:-.02em}
@media (max-width:520px){
  .facts{font-size:.84rem}
  .facts li{padding:0 .8rem}
  .facts .num{font-size:.98rem}
}
/* sections */
section{padding-block:clamp(30px,4.6vw,54px);border-top:1px solid var(--border)}
h2{margin:0 0 .4rem;font-size:clamp(1.22rem,2.4vw,1.5rem);letter-spacing:-.02em;font-weight:650}
.section-sub{margin:0 0 1.7rem;color:var(--text-2);font-size:.96rem}
/* install */
.install{display:grid;grid-template-columns:1fr 1fr;gap:1rem}
@media (max-width:760px){.install{grid-template-columns:1fr}}
.card{border:1px solid var(--border);border-radius:var(--radius);padding:1.05rem 1.15rem 1.15rem;
  min-width:0;background:var(--bg-elev)}
.card-head{display:flex;align-items:flex-start;gap:.7rem;margin-bottom:.9rem}
.step{flex:0 0 auto;font-family:var(--mono);font-size:.82rem;font-weight:600;
  color:var(--accent-strong);padding-top:.1rem;min-width:1.1rem}
.card h3{margin:0;font-size:.98rem;font-weight:650;letter-spacing:-.01em}
.card-sub{margin:.15rem 0 0;font-size:.84rem;color:var(--text-2)}
.card-head .copy{margin-left:auto;flex:0 0 auto}
.copy{display:inline-flex;align-items:center;gap:.38rem;font:inherit;font-size:.78rem;
  font-weight:600;color:var(--text-2);background:transparent;border:1px solid var(--border-strong);
  border-radius:5px;padding:.3rem .55rem;cursor:pointer;
  transition:color .15s,border-color .15s,background .15s}
.copy:hover{color:var(--text);border-color:var(--accent);background:var(--accent-soft)}
.copy[data-copied="true"]{color:var(--accent-strong);border-color:var(--accent);
  background:var(--accent-soft)}
.copy svg{width:13px;height:13px;flex:0 0 auto}
.code{margin:0;background:var(--code-bg);border:1px solid var(--code-border);border-radius:5px;
  padding:.78rem .95rem;overflow-x:auto;font-family:var(--mono);font-size:.85rem;line-height:1.75;
  color:var(--text);white-space:pre}
code{font-family:var(--mono);font-size:.9em}
p code,.card-sub code,.hint code,.foot-grid code{background:var(--bg-subtle);
  border:1px solid var(--border);border-radius:4px;padding:.04em .34em;font-size:.85em;color:var(--text)}
.hint{margin:1rem 0 0;font-size:.86rem;color:var(--text-3)}
/* packages */
.pkg-head{display:flex;align-items:baseline;gap:.75rem;flex-wrap:wrap;margin-bottom:1.1rem}
.count{font-family:var(--mono);font-size:.78rem;color:var(--text-3)}
.toolbar{display:flex;gap:.7rem;flex-wrap:wrap;align-items:center;margin-bottom:.9rem}
.search{position:relative;flex:1 1 260px;min-width:0}
.search svg{position:absolute;left:.7rem;top:50%;transform:translateY(-50%);
  width:15px;height:15px;color:var(--text-3);pointer-events:none}
#filter{width:100%;font:inherit;font-size:.92rem;color:var(--text);background:var(--bg-elev);
  border:1px solid var(--border-strong);border-radius:5px;padding:.52rem .8rem .52rem 2.15rem;
  transition:border-color .15s}
#filter::placeholder{color:var(--text-3)}
#filter:focus-visible{border-color:var(--accent)}
.tabs{display:inline-flex;gap:.15rem;background:var(--bg-subtle);border:1px solid var(--border);
  border-radius:6px;padding:.2rem;flex:0 0 auto}
.tab{font:inherit;font-family:var(--mono);font-size:.79rem;font-weight:600;color:var(--text-2);
  background:transparent;border:0;border-radius:4px;padding:.3rem .58rem;cursor:pointer;
  transition:background .15s,color .15s}
.tab[aria-pressed="true"]{background:var(--bg-elev);color:var(--text);
  box-shadow:0 1px 1px rgba(20,25,23,.06)}
.tab:hover{color:var(--text)}
/* table */
.table-wrap{border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;
  background:var(--bg-elev)}
.pkgs{width:100%;border-collapse:collapse;font-size:.92rem}
.pkgs thead th{text-align:left;font-size:.79rem;font-weight:600;color:var(--text-3);
  padding:.62rem .85rem;border-bottom:1px solid var(--border-strong);white-space:nowrap;
  background:var(--bg-subtle)}
.pkgs td{padding:.7rem .85rem;border-bottom:1px solid var(--border);vertical-align:baseline}
.pkgs tbody tr:last-child td{border-bottom:0}
.pkgs tbody tr:hover{background:var(--bg-subtle)}
.c-name .pname{font-family:var(--mono);font-weight:600;font-size:.94rem;color:var(--text);
  overflow-wrap:anywhere}
.c-ver{white-space:nowrap;color:var(--text-2)}
.badge{display:inline-block;font-family:var(--mono);font-size:.74rem;color:var(--text-2);
  background:var(--bg-subtle);border:1px solid var(--border);border-radius:4px;
  padding:.06rem .4rem;white-space:nowrap}
.c-comp,.c-channel{white-space:nowrap;color:var(--text-2);font-size:.87rem}
.c-size{text-align:right;white-space:nowrap;color:var(--text-2);font-size:.84rem}
.c-desc{min-width:18ch}
.desc-main{display:block;color:var(--text)}
.desc-ext{display:block;margin-top:.15rem;font-size:.84rem;color:var(--text-3)}
.empty{padding:2.2rem 1rem;text-align:center;color:var(--text-3);font-size:.9rem}
/* mobile: rows become cards; headers stay associated via data-label */
@media (max-width:720px){
  .table-wrap{border:0;border-radius:0;overflow:visible;background:transparent}
  .pkgs{display:block;font-size:.94rem}
  .pkgs thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
  .pkgs tbody{display:block}
  .pkgs tbody tr{display:block;border:1px solid var(--border);border-radius:var(--radius);
    background:var(--bg-elev);padding:.5rem .9rem;margin-bottom:.65rem}
  .pkgs tbody tr:hover{background:var(--bg-elev)}
  .pkgs td{display:flex;gap:.8rem;padding:.24rem 0;border:0;align-items:baseline}
  .pkgs td::before{content:attr(data-label);flex:0 0 5rem;font-size:.76rem;font-weight:600;
    color:var(--text-3)}
  .pkgs td.c-name{padding-bottom:.4rem;margin-bottom:.12rem;border-bottom:1px solid var(--border)}
  .pkgs td.c-name::before{content:none}
  .pkgs td.c-name .pname{font-size:1.02rem}
  .c-size{text-align:left}
  .c-desc{min-width:0}
  .desc-main{display:inline}
}
/* footer */
.footer{border-top:1px solid var(--border);margin-top:clamp(30px,5vw,60px);
  padding-block:clamp(32px,5vw,56px);background:var(--bg-subtle)}
.foot-grid{display:grid;grid-template-columns:1.5fr 1fr 1fr;gap:2rem}
@media (max-width:760px){.foot-grid{grid-template-columns:1fr;gap:1.7rem}}
.foot-grid h2{font-size:.82rem;font-weight:650;color:var(--text);margin:0 0 .5rem}
.foot-grid p{margin:0 0 .5rem;font-size:.88rem;color:var(--text-2);max-width:42ch}
.foot-grid .keylink{font-family:var(--mono);font-size:.85rem}
.fineprint{margin-top:2rem;font-size:.78rem;color:var(--text-3)}
@media (prefers-reduced-motion:reduce){
  *{animation:none!important;transition:none!important}
}
</style>
</head>
<body>
<a class="skip" href="#packages">Skip to packages</a>
<header class="site-header">
  <div class="wrap nav">
    <a class="brand" href="#top">
      <svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
        <path d="M12 2.5 21 7v10l-9 4.5L3 17V7z"/><path d="M3 7l9 4.5L21 7"/><path d="M12 11.5v10"/>
      </svg>
      <span>%%LABEL%%</span>
    </a>
    <nav class="navlinks" aria-label="Sections">
      <a href="#install">Install</a>
      <a href="#packages">Packages</a>
      <a href="#about">About</a>
    </nav>
  </div>
</header>
<main id="top">
  <section class="hero wrap">
    <h1>Packages for EwokOS.</h1>
    <p class="lede">A signed, apt-like binary repository. Add this source to a
      device, sync the indexes, and install any package below by name.</p>
    %%FACTS%%
  </section>
  <section id="install" class="wrap">
    <h2>Install</h2>
    <p class="section-sub">Two steps on a device with the <code>ept</code> client.</p>
    <div class="install">
      <div class="card">
        <div class="card-head">
          <span class="step" aria-hidden="true">1</span>
          <div>
            <h3>Add the repository</h3>
            <p class="card-sub">Write this line into <code>/etc/epkg/repo.conf</code></p>
          </div>
          <button type="button" class="copy js-only" data-copy="%%BASE%%" aria-label="Copy repository URL">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>
            <span class="label">Copy</span>
          </button>
        </div>
        <pre class="code"><code>%%BASE%%</code></pre>
      </div>
      <div class="card">
        <div class="card-head">
          <span class="step" aria-hidden="true">2</span>
          <div>
            <h3>Update and install</h3>
            <p class="card-sub">Sync the signed indexes, then install by name</p>
          </div>
          <button type="button" class="copy js-only" data-copy="ept update&#10;ept install &lt;name&gt;" aria-label="Copy update and install commands">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>
            <span class="label">Copy</span>
          </button>
        </div>
        <pre class="code"><code>ept update
ept install &lt;name&gt;</code></pre>
      </div>
    </div>
    <p class="hint">Replace <code>&lt;name&gt;</code> with any package below, for example <code>ept install lua</code>.</p>
  </section>
  <section id="packages" class="wrap">
    <div class="pkg-head">
      <h2>Packages</h2>
      <span class="count" id="pkg-count">%%COUNT%%</span>
    </div>
    <div class="toolbar js-only" role="group" aria-label="Filter packages">
      <div class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <label class="sr-only" for="filter">Filter packages</label>
        <input id="filter" type="search" placeholder="Filter by name, description, component&hellip;" autocomplete="off" spellcheck="false">
      </div>
      <div class="tabs" role="group" aria-label="Architecture">
        %%ARCH_TABS%%
      </div>
    </div>
    <div class="table-wrap">
      <table class="pkgs">
        <caption class="sr-only">Package list: name, version, architecture, component, channel, download size and description.</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Version</th>
            <th scope="col">Arch</th>
            <th scope="col">Component</th>
            <th scope="col">Channel</th>
            <th scope="col" style="text-align:right">Size</th>
            <th scope="col">Description</th>
          </tr>
        </thead>
        <tbody id="pkg-body">
%%ROWS%%
        </tbody>
      </table>
    </div>
    <p class="empty" id="empty" hidden>No packages match your filter.</p>
  </section>
</main>
<footer class="footer" id="about">
  <div class="wrap">
    <div class="foot-grid">
      <div>
        <h2>Signed index</h2>
        <p>Each channel publishes a signed <code>Release</code>
          (<code>InRelease</code> and <code>Release.gpg</code>). Verify the
          signature before trusting a downloaded package.</p>
        <p class="keylink"><a href="%%BASE%%/repo.pub">repo.pub</a> &mdash; OpenPGP public key</p>
      </div>
      <div>
        <h2>This repository</h2>
        <p><code>%%BASE%%</code></p>
        <p>Channels <span class="mono">%%CHANNELS%%</span></p>
        <p>Components <span class="mono">%%COMPONENTS%%</span></p>
        <p>Architectures <span class="mono">%%ARCHES%%</span></p>
      </div>
      <div>
        <h2>About</h2>
        <p>%%LABEL%% is an apt-like binary package archive for EwokOS, consumed by
          the <code>ept</code> client and installed with <code>epkg</code>.</p>
      </div>
    </div>
    <p class="fineprint">Statically generated index. No tracking, no analytics.</p>
  </div>
</footer>
<noscript><p class="wrap hint">JavaScript is off &mdash; the full package list is
  shown below. Filtering and copy buttons are unavailable.</p></noscript>
<p id="status" class="sr-only" aria-live="polite"></p>
<script>
(function(){
  var rows = Array.prototype.slice.call(document.querySelectorAll('#pkg-body tr.pkg'));
  var input = document.getElementById('filter');
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  var countEl = document.getElementById('pkg-count');
  var empty = document.getElementById('empty');
  var status = document.getElementById('status');
  var total = rows.length;
  var arch = '';

  function apply(){
    var q = (input && input.value || '').trim().toLowerCase();
    var shown = 0;
    for (var i = 0; i < rows.length; i++){
      var r = rows[i];
      var a = r.getAttribute('data-arch') || '';
      // an arch-independent row (data-arch="all") ships to every architecture
      var okA = !arch || a === 'all' || (' ' + a + ' ').indexOf(' ' + arch + ' ') > -1;
      var okQ = !q || (r.getAttribute('data-search') || '').indexOf(q) > -1;
      var vis = okA && okQ;
      r.hidden = !vis;
      if (vis) shown++;
    }
    if (countEl) countEl.textContent = shown + ' of ' + total;
    if (empty) empty.hidden = shown !== 0;
  }

  if (input) input.addEventListener('input', apply);

  tabs.forEach(function(t){
    t.addEventListener('click', function(){
      arch = t.getAttribute('data-arch') || '';
      tabs.forEach(function(x){ x.setAttribute('aria-pressed', x === t ? 'true' : 'false'); });
      apply();
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('.copy'), function(btn){
    btn.addEventListener('click', function(){
      var text = btn.getAttribute('data-copy') || '';
      var label = btn.querySelector('.label');
      var original = label ? label.textContent : '';
      function done(ok){
        if (!ok) return;
        btn.setAttribute('data-copied', 'true');
        if (label) label.textContent = 'Copied';
        if (status) status.textContent = 'Copied to clipboard';
        setTimeout(function(){
          btn.removeAttribute('data-copied');
          if (label) label.textContent = original;
        }, 1800);
      }
      function fallback(){
        try {
          var ta = document.createElement('textarea');
          ta.value = text; ta.setAttribute('readonly', '');
          ta.style.position = 'absolute'; ta.style.left = '-9999px';
          document.body.appendChild(ta); ta.select();
          var ok = document.execCommand('copy');
          document.body.removeChild(ta); done(ok);
        } catch (e) {}
      }
      if (navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(text).then(function(){ done(true); }, fallback);
      } else { fallback(); }
    });
  });

  apply();
})();
</script>
</body>
</html>
"""


def render(meta, packages):
    """Return the complete landing page as a single HTML string."""
    meta = meta or {}
    packages = list(packages or [])

    label = meta.get("label") or "EwokOS"
    base = (meta.get("base") or "").rstrip("/")
    channels = list(meta.get("channels") or [])
    components = list(meta.get("components") or [])
    arches = list(meta.get("arches") or [])

    # stable display order: channel, component, name; fold per-arch entries
    packages = sorted(packages, key=lambda p: (
        str(p.get("channel", "")), str(p.get("component", "")),
        str(p.get("name", "")).lower(), str(p.get("architecture", "")),
    ))
    groups = _group(packages)

    rows = "\n".join(_row(g) for g in groups) or (
        '<tr><td colspan="7" class="empty">No packages yet.</td></tr>')

    unique_pkgs = len(groups)

    def _plural(n, one, many):
        return "%d %s" % (n, one if n == 1 else many)

    facts = _facts([
        (unique_pkgs, "packages" if unique_pkgs != 1 else "package"),
        (len(arches), "architectures" if len(arches) != 1 else "architecture"),
        (len(channels), "channels" if len(channels) != 1 else "channel"),
        (len(components), "components" if len(components) != 1 else "component"),
    ])

    count = _plural(unique_pkgs, "package", "packages")

    out = _TEMPLATE
    replacements = {
        "%%TITLE%%": _h("%s — package repository" % label),
        "%%LABEL%%": _h(label),
        "%%BASE%%": _h(base),
        "%%FACTS%%": facts,
        "%%COUNT%%": _h(count),
        "%%ARCH_TABS%%": _arch_tabs(arches),
        "%%ROWS%%": rows,
        "%%CHANNELS%%": _h(", ".join(str(c) for c in channels)),
        "%%COMPONENTS%%": _h(", ".join(str(c) for c in components)),
        "%%ARCHES%%": _h(", ".join(str(a) for a in arches)),
    }
    for token, value in replacements.items():
        out = out.replace(token, value)
    return out


# ---------------------------------------------------------------------------
# 404 page
#
# Cloudflare Pages serves this file (at the site root) for any path it cannot
# resolve AND returns a real HTTP 404 status for it. Its presence at the root
# also *disables* the SPA index.html fallback (which otherwise answers missing
# paths with 200 + the landing page — the "phantom present" bug). Same palette
# and typography as the landing page, but deliberately tiny and self-contained.
# ---------------------------------------------------------------------------
_404_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fafbfa" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f1211" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex">
<title>404 — not found · %%%LABEL%%%</title>
<style>
:root{
  --bg:#fafbfa; --bg-elev:#ffffff; --bg-subtle:#f2f4f2;
  --text:#191c1a; --text-2:#565e5a; --text-3:#666d69;
  --border:#e7eae7;
  --accent:#1f6b4f; --accent-strong:#185741;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  --sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0f1211; --bg-elev:#171b19; --bg-subtle:#1b211e;
    --text:#e9ece9; --text-2:#a6aeaa; --text-3:#8b938e;
    --border:#242b27;
    --accent:#68cf9f; --accent-strong:#8fe0b8;
  }
}
*,*::before,*::after{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;
  background:var(--bg);color:var(--text);font-family:var(--sans);
  font-size:16px;line-height:1.65;-webkit-font-smoothing:antialiased}
a{color:var(--accent-strong);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:.16em}
.wrap{width:100%;max-width:640px;margin:0 auto;padding:0 clamp(18px,5vw,32px)}
header{border-bottom:1px solid var(--border)}
.nav{display:flex;align-items:center;height:58px;gap:.55rem}
.brand{display:flex;align-items:center;gap:.55rem;font-weight:650;
  color:var(--text);letter-spacing:-.01em;font-size:.98rem}
.brand svg{width:20px;height:20px;color:var(--accent)}
main{flex:1;display:flex;align-items:center;padding:clamp(40px,10vh,96px) 0}
.kicker{font-family:var(--mono);font-size:.8rem;letter-spacing:.14em;
  text-transform:uppercase;color:var(--text-3);margin:0 0 .9rem}
h1{margin:0;font-size:clamp(1.9rem,5vw,2.7rem);line-height:1.08;
  letter-spacing:-.028em;font-weight:680}
p.lede{margin:1rem 0 0;max-width:48ch;color:var(--text-2);
  font-size:clamp(1rem,2vw,1.1rem)}
.back{display:inline-block;margin-top:1.9rem;font-family:var(--mono);
  font-size:.9rem;font-weight:600;padding:.6rem .95rem;border-radius:6px;
  border:1px solid var(--border);background:var(--bg-elev);color:var(--accent-strong)}
.back:hover{text-decoration:none;border-color:var(--accent);background:var(--bg-subtle)}
footer{border-top:1px solid var(--border);color:var(--text-3);font-size:.78rem}
footer .wrap{padding-block:1.1rem}
</style>
</head>
<body>
<header><div class="wrap nav">
  <span class="brand">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
      <path d="M12 2.5 21 7v10l-9 4.5L3 17V7z"/><path d="M3 7l9 4.5L21 7"/><path d="M12 11.5v10"/>
    </svg>
    <span>%%%LABEL%%%</span>
  </span>
</div></header>
<main><div class="wrap">
  <p class="kicker">Error 404</p>
  <h1>Page not found.</h1>
  <p class="lede">The path you requested does not exist on this package
    repository. Repository indexes live under <code>/dists/</code> and package
    files under <code>/pool/</code>.</p>
  <a class="back" href="/">&larr; Back to the package index</a>
</div></main>
<footer><div class="wrap">%%%LABEL%%% — signed package repository for EwokOS.</div></footer>
</body>
</html>
"""


def render_404(meta=None):
    """Return a small, self-contained 404 page (same look as the landing page).

    Deploy this as ``404.html`` at the site root: Cloudflare Pages uses it both
    as the response body for unmatched paths *and* to return a real HTTP 404
    (and it suppresses the SPA ``index.html`` 200-fallback).
    """
    meta = meta or {}
    label = meta.get("label") or "EwokOS"
    return _404_TEMPLATE.replace("%%%LABEL%%%", _h(label))


# ---------------------------------------------------------------------------
# Directory listing (Apache/nginx-autoindex style)
#
# One self-contained HTML page per directory, generated AFTER dists/ + pool/
# are written. It lets a browser walk the source tree and click to download,
# like https://mirrors.aliyun.com/ubuntu/. It reuses the landing page palette
# (same --bg/--text/--border/--accent variables, light+dark), plus a --fg alias
# so styles written against --fg work unchanged.
#
# The site root's landing index.html is NEVER overwritten: make-repo.py only
# calls this for sub-directories (never for OUT itself) and always excludes a
# directory's own index.html from the listing.
# ---------------------------------------------------------------------------
_DIR_CSS = r"""
:root{
  --bg:#fafbfa; --bg-elev:#ffffff; --bg-subtle:#f2f4f2;
  --text:#191c1a; --fg:#191c1a; --text-2:#565e5a; --text-3:#666d69;
  --border:#e7eae7; --border-strong:#d6dad7;
  --accent:#1f6b4f; --accent-strong:#185741; --accent-fg:#ffffff;
  --accent-soft:#e8f1ec; --code-bg:#f5f7f5;
  --radius:6px; --wrap:1040px;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  --sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0f1211; --bg-elev:#171b19; --bg-subtle:#1b211e;
    --text:#e9ece9; --fg:#e9ece9; --text-2:#a6aeaa; --text-3:#8b938e;
    --border:#242b27; --border-strong:#333b36;
    --accent:#68cf9f; --accent-strong:#8fe0b8; --accent-fg:#07251a;
    --accent-soft:rgba(104,207,159,.13); --code-bg:#121614;
  }
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font-family:var(--sans);
  font-size:15px;line-height:1.6;-webkit-font-smoothing:antialiased}
a{color:var(--accent-strong);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:.16em}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:3px}
.wrap{max-width:var(--wrap);margin:0 auto;padding:0 clamp(16px,4vw,28px)}
header.site{border-bottom:1px solid var(--border);background:var(--bg-subtle)}
.nav{display:flex;align-items:center;gap:.6rem;height:54px;font-size:.9rem;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:.5rem;font-weight:650;color:var(--fg)}
.brand svg{width:19px;height:19px;color:var(--accent)}
.mono{font-family:var(--mono);font-variant-numeric:tabular-nums}
.dim{color:var(--text-3)}
main{padding:clamp(20px,4vw,38px) 0 48px}
h1{margin:0 0 .25rem;font-size:clamp(1.35rem,3vw,1.7rem);letter-spacing:-.02em;font-weight:660}
.sub{margin:0 0 1.2rem;color:var(--text-2);font-size:.88rem}
.crumbs{font-family:var(--mono);font-size:.88rem;color:var(--text-3);
  word-break:break-all;margin:0 0 1.2rem}
.crumbs a{color:var(--text-2)}
.crumbs a:hover{color:var(--accent-strong)}
.crumbs .sep{color:var(--text-3);padding:0 .15rem}
table.dir{width:100%;border-collapse:collapse;font-size:.9rem;
  border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;background:var(--bg-elev)}
table.dir thead th{text-align:left;font-size:.76rem;font-weight:600;color:var(--text-3);
  padding:.55rem .85rem;border-bottom:1px solid var(--border-strong);background:var(--bg-subtle);white-space:nowrap}
table.dir td{padding:.5rem .85rem;border-bottom:1px solid var(--border);vertical-align:baseline}
table.dir tbody tr:last-child td{border-bottom:0}
table.dir tbody tr:hover{background:var(--bg-subtle)}
td.n{font-family:var(--mono);overflow-wrap:anywhere}
td.n .dir-ico{color:var(--accent);padding-right:.15rem}
td.s,td.t{white-space:nowrap;color:var(--text-2);font-size:.84rem;text-align:right}
td.t{font-family:var(--mono);text-align:left;padding-left:1rem}
@media (max-width:560px){td.t{display:none}table.dir thead th:nth-child(3){display:none}}
footer.site{border-top:1px solid var(--border);color:var(--text-3);font-size:.76rem;
  background:var(--bg-subtle);padding-block:.9rem}
.empty{padding:1.4rem .85rem;text-align:center;color:var(--text-3)}
"""


def _dir_human_size(n):
    """Human-readable size for a file entry; '—' for directories / unknown."""
    if n is None:
        return "—"
    try:
        n = int(n)
    except (TypeError, ValueError):
        return "—"
    if n < 0:
        return "—"
    if n < 1024:
        return "%d B" % n
    for unit in ("KB", "MB", "GB", "TB"):
        n /= 1024.0
        if n < 1024 or unit == "TB":
            return "%s %s" % (("%.1f" % n).rstrip("0").rstrip("."), unit)
    return "—"


def _dir_mtime(t):
    """UTC 'YYYY-MM-DD HH:MM' for an epoch timestamp; '' if unknown."""
    if not t:
        return ""
    try:
        import time as _time
        return _time.strftime("%Y-%m-%d %H:%M", _time.gmtime(float(t)))
    except (TypeError, ValueError, OverflowError):
        return ""


def _crumbs(relpath, home_href, source_href):
    """Breadcrumb from the site root down to this directory. The first node is
    the source root (e.g. /eworkos); its parent link is the site home."""
    parts = [p for p in (relpath or "").split("/") if p]
    out = ['<a href="%s">%s</a>' % (_h(home_href or "/"), "&#8962;")]
    if not parts:
        return "".join(out)
    # Build cumulative hrefs with a trailing slash so browsers fetch dir index.
    cum = ""
    # Anchor the first segment to the source root so links stay within /eworkos.
    base = source_href.rstrip("/") if source_href else ""
    for i, seg in enumerate(parts):
        if i == 0 and base:
            cum = base + "/"
        else:
            cum = (cum if cum.endswith("/") else cum + "/") + seg + "/"
        href = cum
        if i == len(parts) - 1:
            out.append('<span class="sep">/</span><span>%s</span>' % _h(seg))
        else:
            out.append('<span class="sep">/</span><a href="%s">%s</a>' % (_h(href), _h(seg)))
    return "".join(out)


def render_dirlisting(meta, relpath, entries):
    """Return a self-contained directory-index HTML page.

    meta: {
        "label":     "EwokOS",          # brand text
        "home_href": "/",               # site root (landing page)
        "source_href":"/eworkos",       # this source's root (breadcrumb anchor)
    }
    relpath: directory path relative to the site root, e.g. "eworkos/dists/stable"
             ("" for a source root like "eworkos").
    entries: list of {"name", "is_dir", "size", "mtime"} for the DIRECT children;
             a child named "index.html" is skipped here (never lists itself).

    Directories sort before files; within each group, by name (case-insensitive).
    """
    meta = meta or {}
    label = meta.get("label") or "EwokOS"
    home_href = meta.get("home_href") or "/"
    source_href = meta.get("source_href") or ""

    ents = [e for e in (entries or []) if e.get("name") not in (None, "", "index.html")]
    ents.sort(key=lambda e: (0 if e.get("is_dir") else 1,
                             str(e.get("name", "")).lower()))

    rows = []
    # 'Parent directory' link (except at the source root itself, where the
    # breadcrumb's house icon already goes home).
    parts = [p for p in (relpath or "").split("/") if p]
    if len(parts) > 1:
        rows.append(
            '<tr><td class="n" data-label="Name"><span class="dir-ico">&#8629;</span>'
            '<a href="../">Parent directory</a></td>'
            '<td class="s" data-label="Size">&mdash;</td>'
            '<td class="t" data-label="Modified"></td></tr>')
    for e in ents:
        name = str(e.get("name", ""))
        if e.get("is_dir"):
            rows.append(
                '<tr><td class="n" data-label="Name"><span class="dir-ico">&#128193;</span>'
                '<a href="%s/">%s/</a></td>'
                '<td class="s" data-label="Size">&mdash;</td>'
                '<td class="t" data-label="Modified">%s</td></tr>'
                % (_h(name), _h(name), _h(_dir_mtime(e.get("mtime")))))
        else:
            rows.append(
                '<tr><td class="n" data-label="Name">'
                '<a href="%s">%s</a></td>'
                '<td class="s" data-label="Size">%s</td>'
                '<td class="t" data-label="Modified">%s</td></tr>'
                % (_h(name), _h(name), _h(_dir_human_size(e.get("size"))),
                   _h(_dir_mtime(e.get("mtime")))))
    body = "\n".join(rows) or '<tr><td colspan="3" class="empty">This directory is empty.</td></tr>'

    title = "/" + (relpath or "")
    return """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>Index of %(title)s &middot; %(label)s</title>
<style>%(css)s</style>
</head>
<body>
<header class="site"><div class="wrap nav">
  <a class="brand" href="%(home)s">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 2.5 21 7v10l-9 4.5L3 17V7z"/><path d="M3 7l9 4.5L21 7"/><path d="M12 11.5v10"/></svg>
    <span>%(label)s</span>
  </a>
  <span class="dim mono">package source</span>
</div></header>
<main><div class="wrap">
  <h1>Index of <span class="mono">%(title)s</span></h1>
  <p class="sub">%(n)d entr%(plural)s &middot; click a name to open or download.</p>
  <p class="crumbs">%(crumbs)s</p>
  <table class="dir">
    <thead><tr><th scope="col">Name</th><th scope="col" style="text-align:right">Size</th><th scope="col" style="padding-left:1rem">Modified (UTC)</th></tr></thead>
    <tbody>
%(body)s
    </tbody>
  </table>
</div></main>
<footer class="site"><div class="wrap">%(label)s &mdash; signed package repository for EwokOS.</div></footer>
</body>
</html>
""" % {
        "title": _h(title),
        "label": _h(label),
        "css": _DIR_CSS,
        "home": _h(home_href),
        "crumbs": _crumbs(relpath, home_href, source_href),
        "n": len(ents),
        "plural": "" if len(ents) == 1 else "s",
        "body": body,
    }
