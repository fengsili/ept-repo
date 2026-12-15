# ept-repo 源站生成器 · 项目设计（从脚本到工程）

> 状态：**设计（待实施）**。本文设计 `ept-repo` 生成器本身如何从"两个大 py 脚本"重构为规范化的 **Node.js npm 项目**。
> 部署形态见 [SOURCE_SITE_ARCHITECTURE.md](SOURCE_SITE_ARCHITECTURE.md)（R2 存储 + Pages 界面 + Worker 路由）；本文只关心**生成器代码**。
> 铁律：**重构后产物必须与原 Python 版逐字节等价**（有基线可比）。

---

## 0. 目标与边界

- **目标**：让 `ept-repo` 成为一个可维护的软件项目（模块化、有测试、有 README、有 `package.json`），而不是两个 800+ 行的脚本。
- **不变**：CLI、环境变量、产物目录结构、HTML 内容、签名行为——**全部保持**（回归用逐字节基线验证）。
- **不变（技术栈边界）**：纯静态站生成器，**无后端、运行时零服务**；Node 仅作构建工具，零外部运行时依赖（只用 Node 标准库 `fs/crypto/zlib/child_process`）。
- **不做**：不引入 React/Vite/Tailwind 等前端框架（见 [STATIC_VS_R2_VS_WORKER.md] 与前端决策）；不改部署架构；不改包内容。

---

## 1. 现状（待重构）

| 文件 | 行数 | 职责 |
|---|---|---|
| `make-repo.py` | 860 | 全部逻辑集中在 `main()`：CLI 解析、包发现、`eop-build` 打包、校验和、生成 Packages/Release/InRelease/Contents/i18n/by-hash、gpg 签名、增量构建、根目录白名单守卫。顶层有 `env/split_list/run/run_capture/sha_file/sha_file_multi/arr/vercmp 家族`。 |
| `landing.py` | 944 | `render()`(首页) / `render_404()` / `render_dirlisting()`(目录页) + helpers + 两个巨型内嵌字符串 `_TEMPLATE`(~388 行 HTML+CSS+JS)、`_DIR_CSS`。 |
| `make-repo.sh` | 12 | 对 make-repo.py 的薄包装（`python3 make-repo.py "$@"`）。 |
| `publish-r2.sh` | 84 | R2 同步发布（`aws s3 sync --delete`，按前缀）。 |

问题：单文件巨型 `main()` 内大量嵌套闭包、逻辑与 I/O 交织、无测试、无模块边界——难维护、难测试、难复用。

---

## 2. 目标结构（npm 项目）

```
ept-repo/
├── package.json              # name "ept-repo", type: "commonjs"(或 module), bin, scripts{test,build}
├── README.md                 # 项目说明 + 构建用法
├── bin/
│   └── ept-repo.js           # 可执行入口（#!/usr/bin/env node）：解析 argv → 调 src/cli
├── src/
│   ├── config.js             # env()/splitList()/CLI 解析/常量默认值
│   ├── util.js               # run/runCapture(execFile)、shaFile/shaFileMulti(crypto)、write helpers
│   ├── version.js            # dpkg 版本比较：_verSplit/_verrevcmp/vercmp/_verOrder/_entryOrder（逐逻辑照搬）
│   ├── packages.js           # discoverPackages/filesFor/payloadFor/installedSize/entryDict
│   ├── build.js              # buildEop/payloadMtime/去重/增量写
│   ├── index.js              # 每频道 Packages/Release/InRelease/Contents/i18n/by-hash 生成
│   ├── signing.js            # gpg 密钥生成/导出/签名
│   ├── site.js               # 站点根 landing/404/目录页 生成 + 根目录白名单守卫
│   └── landing/
│       ├── templates/
│       │   ├── index.html    # 首页模板（从 _TEMPLATE 逐字符抽出，含占位符）
│       │   ├── dir.html      # 目录页模板
│       │   └── 404.html      # 404 模板
│       ├── styles/
│       │   ├── site.css      # 从 _TEMPLATE 的 <style> 抽出
│       │   └── dir.css       # 从 _DIR_CSS 抽出
│       ├── scripts/
│       │   └── site.js       # 从 _TEMPLATE 的 <script> 抽出
│       ├── helpers.js        # _h/_humanSize/_descriptionCells/_archLabel/_sizeLabel/_row/_group/_archTabs/_facts/_dirHumanSize/_dirMtime/_crumbs
│       └── pages.js          # render/render404/renderDirListing（读模板→填数据→内联回单文件）
├── tests/                    # node:test
│   ├── version.test.js       # vercmp 已知对照（取自 dpkg 行为）
│   ├── landing.test.js       # helpers/渲染冒烟
│   └── e2e.test.js           # 端到端：生成 → 与基线目录比对
├── scripts/
│   └── publish-r2.sh         # 沿用现有发布脚本（可保留为 sh）
└── make-repo.sh              # 兼容包装：exec node bin/ept-repo.js "$@"
```

**模板拆分原则**：`_TEMPLATE`/`_DIR_CSS` 里那两大段 HTML/CSS/JS 拆成**真文件**（`.html/.css/.js`，好读好改有高亮），构建时由 `pages.js` **读入、填空、再内联回单文件产物**——产物仍是自包含单文件静态页，且逐字节与原版一致。

---

## 3. 模块职责映射（原文件 → 新模块）

| 原位置 | 新模块 |
|---|---|
| `make-repo.py` L50-107（env/split_list/run/run_capture/sha_file/sha_file_multi/arr） | `src/util.js` + `src/config.js` |
| `make-repo.py` L109-179（_verorder/_verrevcmp/_ver_split/vercmp/_entry_order） | `src/version.js` |
| `make-repo.py` L181-260（CLI+env 常量） | `src/config.js` + `bin/ept-repo.js` |
| `make-repo.py` L262-390（discover/safe_pp/files_for/payload_for/installed_size/entry_dict） | `src/packages.js` |
| `make-repo.py` L391-494（write helpers/build_eop/payload_mtime/去重） | `src/build.js` |
| `make-repo.py` L495-739（source trees/channel/index/by-hash） | `src/index.js` |
| `make-repo.py` L740-771（keyring 导出/拷贝） | `src/signing.js` |
| `make-repo.py` L772-858（landing/目录页/白名单守卫） | `src/site.js` + `src/landing/*` |
| `landing.py` L183-568（_TEMPLATE） | `src/landing/templates/*.html` + `styles/site.css` + `scripts/site.js` |
| `landing.py` L735-794（_DIR_CSS） | `src/landing/styles/dir.css` |
| `landing.py` helpers（_h…_crumbs） | `src/landing/helpers.js` |
| `landing.py` render/render_404/render_dirlisting | `src/landing/pages.js` |

---

## 4. 外部契约（保持不变）

- **CLI**：`ept-repo <src-dir> <out-dir> [--split-arch] [--layout=split|flat] [--incremental]`（`make-repo.sh` 继续用 `python3`→改为 `node`，但调用形式不变）。
- **环境变量**（默认值与原脚本一致）：
  `REPO_BASE`(默认 http://localhost:8080) `EOP_BUILD`(eop-build) `ARCHES`(x86_64) `CHANNELS`(stable) `COMPONENTS`(main) `DEFAULT_COMPONENT` `ORIGIN` `LABEL` `VERSION` `NO_BYHASH` `SIGNING_GNUPGHOME` `SIGN_PASSPHRASE` `SIGN_UID` `SIGN_KEY_ALGO` `LAYOUT`。
- **外部命令**：`EOP_BUILD` 二进制（`child_process.execFile`）、`gpg`（`GNUPGHOME` 环境变量传入）。
- **产物**：同 [SOURCE_SITE_ARCHITECTURE.md] §3 的两棵源树 + 站点根文件；HTML 逐字节一致；gz 解压内容一致；Release/InRelease 除 `Date:`/签名外一致。

---

## 5. 构建与发布（与部署衔接）

```sh
# 1) 生成站点目录（flat 或 split）
cd /root/ept-repo
REPO_BASE="https://eop.eworkos.cc" EOP_BUILD=/tmp/eop-build \
ARCHES="x86_64 aarch64" CHANNELS="stable" COMPONENTS="main contrib" \
  node bin/ept-repo.js /root/ept-repo /tmp/site2 --split-arch

# 2) 界面层 → Pages（站点根 index.html/404.html/repo.pub*）
npx -y wrangler pages deploy /tmp/site2 --project-name=eop --commit-dirty=true

# 3) 存储层 → R2（两棵源树，增量）
set -a; . /root/keys/r2_key.txt; set +a
aws s3 sync /tmp/site2/eworkos       "s3://$R2_BUCKET/eworkos"       --delete --endpoint-url "$R2_ENDPOINT"
aws s3 sync /tmp/site2/eworkos-ports "s3://$R2_BUCKET/eworkos-ports" --delete --endpoint-url "$R2_ENDPOINT"
```

---

## 6. 测试策略

- `npm test`（`node --test`）：
  - **version.test.js**：dpkg 版本比较的边界对照（`1.0 < 1.0-1`、epoch、`~` 排序、`<`/`<=` 别名等），用例取自 dpkg 实测。
  - **landing.test.js**：helpers 的已知输入→输出（human_size、arch 标签、行渲染）冒烟。
  - **e2e.test.js**：跑生成 → 与基线目录逐字节比对（忽略 gz 压缩字节/签名/Date）。
- **验收门槛**：e2e 的"意外差异"必须为 0。

---

## 7. 迁移步骤

1. Node 项目就位（保留旧 `make-repo.py`/`landing.py` 作为规格参照，实施完成后删除或移入 `legacy/`）。
2. 生成基线 `/tmp/site-ref-before`（用**旧 Python**，已存在于 2026-12-15）。
3. Node 版生成 `/tmp/site-ref-node`，逐字节比对，修到零意外差异。
4. `sh make-repo.sh <src> <out>` 兼容实测。
5. 切换发布脚本入口；旧脚本归档。

---

## 8. 待定/风险

- **模板抽取的保真**：`_TEMPLATE` 内混有 `%` 格式化占位符，抽成 `.html` 时需定义清晰的占位语法（保持字节等价是硬指标）。
- **gz 压缩字节**：Node `zlib` 与 Python `gzip` 的默认压缩头/mtime 可能导致 `.gz` 字节不同——但**解压内容一致**即可，`by-hash/` 的文件名为内容校验和，若含 gz 的校验和则会不同；需确认 `Release` 是否对 `.gz` 记账（会，故 by-hash 名可能变，属可接受，但需在文档注明"以内容等价为准"）。
- **gpg 交互**：Node 需完全复刻 `--batch --pinentry-mode loopback` 等参数与环境，确保签名链一致。
- **增量构建**：`--incremental` 的"跳过未变文件 + 裁剪残留"逻辑要照搬，避免破坏 R2 `sync --delete` 的安全性前提。
