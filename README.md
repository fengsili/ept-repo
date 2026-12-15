# ept-repo

EwokOS 包源站生成器 + 自包含静态站点。用 **Vue 3 + Nuxt 3（SSG）+ Node.js** 实现：
把 `pkgs/` 里的软件包打成 `.eop`、生成 apt 兼容的仓库元数据，并把门户首页 / 目录浏览页
渲染成一整套 **纯静态 HTML**。

产物是**完全自包含的静态目录**：可直接整目录部署到任意静态托管（Cloudflare Pages /
GitHub Pages / eo pages 等），**不依赖后端、对象存储或 Worker**。

> 设计文档见 [`docs/`](docs/README.md)（先看 `docs/DECISIONS.md`）。

## 环境

- Node.js ≥ 20（本机 v24），npm。
- 外部命令：`eop-build`（打包 .eop，经 `EOP_BUILD` 指定路径）、`gpg`（签名）、`xz`（.xz 索引）。

## 安装

```sh
npm install --registry=https://registry.npmmirror.com
```

## 构建

```sh
# split 布局（每架构一棵源树 eworkos/ + eworkos-ports/）
REPO_BASE="https://eop.eworkos.cc" EOP_BUILD=/path/to/eop-build \
ARCHES="x86_64 aarch64" CHANNELS="stable" COMPONENTS="main contrib" \
  node src/cli.js . dist/site --split-arch

# 或：npm run build        （等价的 split 构建，输出 dist/site）
# 或：npm run build:flat   （单树 flat 布局，输出 dist/flat）
```

产物结构（自包含）：

```
dist/site/
├── index.html 404.html repo.pub repo.pub.fpr      # 门户 + 信任锚
├── eworkos/{index.html,dists/**,pool/**}          # x86_64 源树（含每层目录页）
└── eworkos-ports/{…}                              # aarch64 源树
```

页面内的 CSS 已内联、无任何外部 JS/CSS 引用；目录请求返回该目录的 `index.html`，
不存在的路径应返回真 404（静态托管需按整目录部署，不要加 SPA 兜底）。

## 部署

自包含，整目录投任意静态托管即可。当前线上用的是「Pages 出界面 + R2 出源树 + Worker 路由」的
增量方案（见 `docs/SOURCE_SITE_ARCHITECTURE.md`），但那是发布优化，构建产物本身与它无关。

## CLI / 环境变量

```
ept-repo <src-dir> <out-dir> [--split-arch] [--layout=split|flat] [--incremental]
```

环境变量（默认值）：`REPO_BASE`(http://localhost:8080) `EOP_BUILD`(eop-build)
`ARCHES`(x86_64) `CHANNELS`(stable) `COMPONENTS`(main) `DEFAULT_COMPONENT` `ORIGIN`
`LABEL` `VERSION` `NO_BYHASH` `INDEX_FORMAT`(deb822|json) `NO_XZ` `NO_ZST`
`NO_PDIFF` `PDIFF_STATE_DIR` `SIGNING_GNUPGHOME` `SIGN_PASSPHRASE` `SIGN_UID`
`SIGN_KEY_ALGO`。

- 索引双写：`Packages`（deb822，给 apt）+ `Packages.json`（给现有 ept）。`INDEX_FORMAT=json`
  可切回「Packages 为 JSON、deb822 另存 `.deb822`」的旧兼容布局。
- apt PDiff：`binary-<arch>/Packages` 变化时生成 `Packages.diff/`（`Index` + `Index.gz`
  + `Patch-<from8>-<to8>.gz/.patch` + `by-hash/SHA256/`），并登记进每-arch 与 suite
  `Release`。上一版 `Packages` 缓存在 `PDIFF_STATE_DIR`（默认
  `~/.cache/ept-repo/pdiff`），首次构建/内容未变时不生成补丁；`NO_PDIFF=1` 关闭。

## 目录结构

```
src/core/      # 纯 Node 生成引擎（无 Vue）：config util version deb822 packages build
               #   indexer release signing emit
src/site/      # Vue 3 + Nuxt 渲染层：pages/ components/ layouts/ composables/ assets/
src/cli.js     # 编排：core 生成 → 写 site-data → nuxt generate → 合并归位
bin/ept-repo.js
tests/         # node --test
scripts/conformance.mjs   # 与 Python 参考生成器对拍版本比较/关系规范化
legacy/        # 旧 make-repo.py / landing.py（行为规格参照，不参与构建）
```

## 测试

```sh
npm test        # 单元测试（版本比较、deb822、core、预渲染）
npm run conform # 与旧 Python 参考逐值对拍（需 python3）
```

## 兼容性

- apt：`Packages`/`Sources`/`Contents-<arch>` 为 deb822 文本，`Release` 含 MD5Sum/SHA1/SHA256 与每-arch
  `Release`、支持 `.gz`/`.xz`/`.zst` 与 by-hash；per-component 的 `i18n/Translation-<lang>`、
  `cnf/Commands-<arch>`、`dep11/Components-<arch>.yml.gz` 均按 apt 的标准布局生成。
  （注意：架构名为 `x86_64`/`aarch64`，用 apt 验证时需 `-o APT::Architecture=x86_64`。）
- ept（本仓库 C 客户端）：读 `Packages.json`。

> i18n 与 Contents 的位置相对旧版有变化：`Translation-<lang>` 现置于 `<component>/i18n/`（Debian
> 布局，apt 取得到）；旧版放在套件根、且为 ept 私有 JSON。套件根 `Contents-<arch>` 仍保留（ept
> 读这里），另按 `--split-arch` 的每棵树生成。dep11 为**空目录占位**（见下）。

## 已知限制

- **dep11（AppStream）为空**：这些包没有 AppStream 元数据，生成的是**仅含合法 DEP-11 头的空目录**
  （`File: DEP-11` / `Version`，无任何 Component 条目），只为让 apt 的 DEP-11 索引目标能解析、
  不报 404，不冒充软件元数据。
- **cnf 命令来源于包的文件清单**：`Commands-<arch>` 只收录包自身 `files`/`files-<arch>` 中位于
  `usr/bin`、`usr/sbin`、`bin`、`sbin` 下**且带可执行位**的文件 basename；无文件清单时该包不出现在
  cnf 中（文件仍为合法结构）。
