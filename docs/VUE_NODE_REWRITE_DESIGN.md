# ept-repo 源站 · Vue 3 + 全 Node 重构设计

> 状态：**设计（替代 [SOURCE_SITE_PROJECT_DESIGN.md] 的 Python 方案）**。
> 决定：**生成器与前端全部用 Node/JS**，前端框架 **Vue 3**，采用 **SSG（构建期预渲染）**——部署到 CF 的仍是纯静态文件，无后端、运行时零服务。
> 部署：**产物 = 完全自包含静态站**，可整目录直投任意静态托管（CF Pages / GH Pages / eo pages），不依赖 R2/Worker；R2+Worker 仅作可选增量发布（见 [SOURCE_SITE_ARCHITECTURE.md]）。
> 本文取代旧的 Python 重构方案；旧的 `make-repo.py`/`landing.py` 降级为"行为规格参照"，实施后归档。

---

## 0. 为什么要 SSG（而不是 SPA）

你要求"放在 CF 上的一个静态"。**只有 SSG 能同时满足**：
- **纯静态**：构建期把每个路由渲染成真 HTML，部署出去就是文件，和现在一样快、可缓存、无运行时依赖。
- **真 404**：目录请求返回真实 `index.html`；不存在的路径返回真 404（不会被 `/*→index.html 200` 兜底毁掉——这是我们线上正在坚持的语义）。
- **SEO / 无 JS 可读**：HTML 里就是内容，爬虫/无 JS 环境友好。

SPA（Vite+Vue Router 只出一个壳）会牺牲以上全部。故 **Vue 3 采用 SSG**。

---

## 1. 技术栈（全 Node / JS）

| 关注点 | 选型 |
|---|---|
| 运行时 | Node.js ≥ 20（本机 v24） |
| 包管理 | npm（标准库优先，零"运行时"依赖；构建期依赖允许） |
| 前端框架 | **Vue 3**（`<script setup>` SFC） |
| SSG 框架 | **Nuxt 3**（`nuxt generate`，官方 Vue3 SSG 方案；`prerender` 枚举动态路由） |
| 样式 | 手写 CSS（`<style scoped>` + 少量全局变量）——**不引 Tailwind**（见前端决策，保持体量与可控） |
| 压缩 | 内置 `node:zlib`（.gz）+ 调 `xz` 命令或 `lzma-native`（.xz） |
| 签名 | 调 `gpg`（`node:child_process`） |
| 打包 .eop | 调 `eop-build`（外部 ELF，`node:child_process`） |
| 测试 | `node --test` + Nuxt 生成物验证脚本 |

> 说明：Nuxt/Vite 属于**构建期依赖**，不打进产物；产物是纯静态 HTML/资产。

---

## 2. 目标仓库结构（单仓，npm workspace 或单 package）

```
ept-repo/
├── package.json                # name "ept-repo"; scripts: build, dev, test
├── nuxt.config.ts              # SSG: ssr true, nitro.preset static, prerender 路由
├── README.md
├── src/
│   ├── core/                   # ★ 纯 Node 生成引擎（无 Vue，可独立测试）
│   │   ├── config.js           # env/CLI 解析、常量（对齐现 make-repo.py 契约）
│   │   ├── util.js             # execFile 封装、sha256/md5/sha1、写文件工具
│   │   ├── version.js          # dpkg 版本比较（逐逻辑照搬 _verrevcmp/vercmp）
│   │   ├── packages.js         # 发现包、filesFor/payloadFor/installedSize/entryDict
│   │   ├── build.js            # buildEop（调 eop-build）、去重、增量写
│   │   ├── indexer.js          # 生成 Packages(deb822)+Packages.json、Sources、Contents、by-hash
│   │   ├── release.js          # Release/InRelease：SHA256+MD5Sum+SHA1 段、每-arch Release、.gz/.xz
│   │   ├── signing.js          # gpg 密钥/签名
│   │   └── emit.js             # 站点数据快照：把"包清单+目录树"输出成 site-data.json（给渲染层）
│   ├── site/                   # ★ Vue 3 + Nuxt 渲染层
│   │   ├── app.vue
│   │   ├── layouts/default.vue
│   │   ├── components/         # PackageTable.vue / DirListing.vue / ArchTabs.vue / Breadcrumbs.vue ...
│   │   ├── pages/
│   │   │   ├── index.vue       # 门户首页（包列表）
│   │   │   ├── [...slug].vue   # 目录浏览页（catch-all，预渲染每个目录）
│   │   │   └── 404.vue         # 404 页
│   │   ├── composables/useSiteData.ts
│   │   └── assets/css/site.css
│   └── cli.js                  # 编排入口：core 生成 → 写 site-data → 触发 nuxt generate → 归位
├── scripts/publish-r2.sh       # 沿用（R2 增量 sync）
├── make-repo.sh                # 兼容包装：exec node src/cli.js "$@"
└── tests/
    ├── version.test.js
    ├── core.test.js
    └── prerender.test.js       # 校验生成的 HTML 路由齐全、数据正确
```

> 前端"真文件"化：现在 `landing.py` 里两大段内嵌字符串，变成真正的 `.vue` 组件 + `.css`——好读、好改、有高亮、可热更新（`nuxt dev`）。

---

## 3. 构建流水线（一次 `npm run build`）

```
┌─ src/cli.js ─────────────────────────────────────────────────────────────┐
│ 1) core: 读 pkgs/，调 eop-build 打 .eop → 写 pool/                        │
│ 2) core: 生成索引 Packages(deb822)+Packages.json / Sources / Contents /   │
│          by-hash / Release(+MD5Sum+SHA1+SHA256, .gz+.xz) / 每-arch Release │
│ 3) core: 导出 site-data.json（包清单 + 目录树：每个目录的条目/大小/mtime）  │
│ 4) nuxt generate: 读 site-data.json，预渲染所有路由 → 静态 HTML           │
│ 5) 归位/合并：站点根(index/404/repo.pub) 与 各源树(dists/pool/目录页)      │
└──────────────────────────────────────────────────────────────────────────┘
产物 /tmp/site2/：
  index.html 404.html repo.pub repo.pub.fpr        → Pages（界面层）
  eworkos/{dists,pool,index.html…}                 → R2 前缀 eworkos/
  eworkos-ports/{…}                                → R2 前缀 eworkos-ports/
```

**关键：SSG 只负责"页面"**——每个目录的 `index.html` 由 `pages/[...slug].vue` 预渲染（路由来自 `site-data.json` 里的目录树）。`dists/`、`pool/`、`Packages*`、`Release*` 这些**数据文件由 core 直接写**（不是 Vue 渲染的），与现在一致。

---

## 4. 路由 & 预渲染策略（动态目录页）

- **首页**：`/` → `index.html`（扫描所有源树，列包卡片/表格，等价现状 `render()`）。
- **目录页**：`/eworkos/...`、`/eworkos-ports/...` → catch-all `pages/[...slug].vue`。
- **预渲染枚举**：`nuxt.config.ts` 的 `nitro.prerender.routes` 由构建脚本动态注入——遍历 `site-data.json` 的目录树，把每个目录路径（如 `/eworkos/dists/stable/main/binary-x86_64/`）列为 prerender 路由。Nuxt 生成时逐个渲染成 `.../index.html`。
- **404**：`error.vue`/`404` 页 → 产出 `404.html`（Pages 用、真 404）。
- **面包屑/返回上级/排序/人类可读大小**：由 `site-data.json` 提供的条目元数据 + Vue 组件计算（等价现状 `render_dirlisting()`）。

> 目录页数量随包增长（现在 eworkos 下 ~39 个），预渲染是 O(目录数) 次模板渲染，构建期一次性完成，运行时零成本。

---

## 5. 数据模型（core → Vue）

`site-data.json`（构建期生成，渲染层只读）：
```jsonc
{
  "meta": { "base":"https://eop.eworkos.cc", "label":"EwokOS", "version":"1.0", "channels":["stable"], "arches":["x86_64","aarch64"] },
  "packages": [ { "name":"lua","version":"5.4.7","arch":"x86_64","section":"main","desc":"…","size":…,"channel":"stable","component":"main" } ],
  "trees": {
    "eworkos":      { "dirs": { "": [entries], "dists":[…], "dists/stable":[…], … } },
    "eworkos-ports":{ "dirs": { … } }
  }
}
```
- `packages` 供首页与目录页的"文件大小/mtime"展示；`trees.*.dirs` 供每个目录页渲染其直接子项。
- 渲染层**不**碰 apt 数据文件本身（那些 core 已写好）。

---

## 6. 与 apt / ept 的索引兼容（重要约束）

- 现状：**ept（C 客户端，`projects/epkg`）读的是 JSON 格式 `Packages`**（`json_get_obj_member(doc,"packages")`）。
- E13 目标：产出 apt 兼容的 **deb822 `Packages`**。
- **兼容方案**：core 同时产出两份——
  - `Packages`（**deb822**，给 `apt`/`dpkg` 工具与传统客户端）；
  - `Packages.json`（现 ept 读的 JSON，保持现有 ept 零改动可读）。
  - 顶层 `Release`/`InRelease` 对两者都记校验和；`by-hash` 也覆盖两者。
  - 后续可选：让 ept 改读 deb822，届时去掉 JSON 双写。
- 该取舍在实施时与正在跑的 E13 结果对齐（E13 用 Python 验证的结构，Node 版照搬）。

---

## 7. 部署映射（产物 = 自包含静态站；托管可选）

**产物是一个完全自包含的静态目录**，可直接整目录部署到任意静态托管（CF Pages / GitHub Pages / eo pages），不依赖 R2/Worker。

| 方式 | 做法 |
|---|---|
| **最简（自包含）** | 整个 `site2/`（`index.html` `404.html` `repo.pub*` + `eworkos/` + `eworkos-ports/`）一把投任意静态托管 |
| **可选优化（当前线上）** | `index.html/404.html/repo.pub*` → Pages；`eworkos/**`、`eworkos-ports/**` → R2 前缀 + Worker 路由（增量 sync、对象级缓存） |

Worker `eop-r2-router` 与域名 `eop.eworkos.cc` **完全不动**。SSG 产物对 Worker 透明（目录 → `index.html` 的映射已由 Worker 处理）。

---

## 8. 验收标准

1. **结构等价**：生成产物目录结构与现版一致（同文件集合；`dists/` `pool/` `index.html` 齐全）。
2. **apt 可用**：临时 `sources.list` 指向本地源，`apt-get update` 成功解析、`apt-cache policy` 读得到包。
3. **页面正确**：预渲染出全部目录页；首页/目录页数据与 `site-data.json` 一致；真 404 生效。
4. **QEMU/浏览器抽检**：`nuxt generate` 产物用静态服务器起，逐页可访问；抽查 `.eop` 下载 200。
5. **ept 回归**：`Packages.json` 仍在，现有 ept 客户端不改也能 update/install。
6. **单元测试**：`npm test` 通过（版本比较、core 逻辑、prerender 路由齐全）。

> 与旧 Python 产物**不追求逐字节相同**（Vue HTML 结构本就不同）；改为"**内容/结构等价 + apt/ept 双可读**"为准。

---

## 9. 迁移步骤

1. 搭 Nuxt 3 + core 骨架（`npm i` 走国内镜像）。
2. 移植 core：`version.js`（dpkg 比较）→ `packages/build/indexer/release/signing` 逐块照搬 Python 逻辑；用 `/tmp/site-ref-before`（旧产物 70 文件）对 `dists/ pool/ Packages* Release*` 做**数据层等价**比对（这些可逐字节/内容比对）。
3. 写 Vue 页面（首页/目录页/404），数据来自 `site-data.json`。
4. 打通 `npm run build` 全链，`nuxt generate` 出全站。
5. apt 实测（§8.2）+ ept 回归（§8.5）。
6. 切换 `make-repo.sh` → `node src/cli.js`；旧 `make-repo.py`/`landing.py` 移入 `legacy/`。

---

## 10. 风险 / 待定

- **Nuxt 体积/复杂度**：Nuxt 是重框架；若嫌重，可退 `Vite + Vue3 + vite-ssg` 或 `@vue/server-renderer` 手写预渲染（更轻、但要自己枚举路由）。**默认 Nuxt 3**，实施时可评估。
- **构建期依赖联网**：`npm i`（nuxt/vue）走国内镜像；CI/离线需预置 `node_modules` 或缓存。
- **.xz 字节确定性**：xz 压缩头/线程数会影响字节；以"解压内容一致"为准，`by-hash` 名可能变（可接受，文档注明）。
- **gzip mtime**：`node:zlib` 与 Python gzip 的 mtime 头可能不同 → gz 字节不同、解压内容同；同理以内容为准。
- **deb822 双写**与 ept 兼容须与 E13 结论对齐。
- **目录页深度/数量增长**：预渲染路由数随包增长，构建时间线性增加（可接受，量大时按需分层）。
