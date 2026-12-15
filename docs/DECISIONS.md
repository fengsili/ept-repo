# ept-repo 源站 · 重构决策与完整设计（一册看完）

> 这份是**总览 + 决策台账 + 完整设计**，取代逐条问答。你慢慢看，有异议指出即可。
> 关联文档：部署架构 [SOURCE_SITE_ARCHITECTURE.md]、托管形态 [STATIC_VS_R2_VS_WORKER.md]、细节设计 [VUE_NODE_REWRITE_DESIGN.md]。

---

## 一、一句话结论

把 ept 源站生成器从"两个 Python 大脚本"重构为 **Vue 3 + Nuxt 3（SSG）+ 全 Node 的工程化项目**；**产物是一个完全自包含的静态站**，可整目录直接投放到任意静态托管（CF Pages / GitHub Pages / eo pages 等），**不依赖任何后端/对象存储/Worker**。R2 + Worker 只是"增量发布"的可选优化，不是产物成立的前提。

---

## 二、决策台账

| # | 决策项 | 结论 | 状态 |
|---|---|---|---|
| 1 | 渲染模式 | **SSG（构建期预渲染成真 HTML）**，不用 SPA | ✅ 已定 |
| 2 | 是否纯静态 | **是**。CF 上只放静态文件，无后端、运行时零服务 | ✅ 已定 |
| 3 | 前端框架 | **Vue 3**（`<script setup>` SFC） | ✅ 已定 |
| 4 | SSG 框架 | **Nuxt 3**（`nuxt generate`） | ✅ 已定 |
| 5 | 生成器语言 | **全 Node**；旧 Python（`make-repo.py`/`landing.py`）退役，移入 `legacy/` 存档 | ✅ 已定 |
| 6 | 前端样式 | 手写 CSS（scoped + 全局变量），**不引 Tailwind/框架**；**视觉直接沿用现有 `landing.py` 的风格**（配色/排版/组件照搬） | ✅ 已定 |
| 7 | 部署形态 | **产物 = 完全自包含静态站**，整目录可直投任意静态托管（CF Pages / GH Pages / eo pages），**不依赖 R2/Worker**；R2+Worker 仅作可选增量发布 | ✅ 已定 |
| 8 | 索引格式 | `Packages`(deb822，给 apt) **+** `Packages.json`(给现有 ept) **双写** | ✅ 已定（接受 T3） |
| 9 | 目录页生成方式 | **A：Nuxt 预渲染动态路由**（`pages/[...slug].vue`，路由由 core 枚举注入） | ✅ 已定（T1=A） |
| 10 | 目录页组件复用 | 抽通用 `PackageTable`/`DirListing` 组件，首页与目录页共用 | ✅ 已定（T2=复用） |

> 全部 1–10 已定稿，可直接开工。

---

## 三、完整设计（已定部分）

### 3.1 为什么要 SSG（不是 SPA）
- **纯静态**：构建期把每个路由渲染成真 HTML → 部署即文件，快、可缓存、无运行时依赖。
- **真 404**：目录请求返回真 `index.html`，不存在的路径返回真 404（不被 `/*→index.html 200` 兜底毁掉——线上正坚持这个语义）。
- **SEO/无 JS 可读**：HTML 里就是内容。
- SPA（只出一个壳 + JS bundle）会牺牲以上全部，故排除。

### 3.2 技术栈（全 Node/JS）
| 关注点 | 选型 |
|---|---|
| Node | ≥20（本机 v24） |
| 包管理 | npm；构建期依赖允许，产物零运行时依赖 |
| 前端 | Vue 3 + Nuxt 3（`nuxt generate`） |
| 样式 | 手写 CSS（scoped） |
| 压缩 | `node:zlib`(.gz) + `xz` 命令(.xz) |
| 签名 | 调 `gpg`（child_process） |
| 打包 .eop | 调 `eop-build`（child_process） |
| 测试 | `node --test` + 生成物验证脚本 |

### 3.3 仓库结构
```
ept-repo/
├── package.json  nuxt.config.ts  README.md
├── src/
│   ├── core/                # ★ 纯 Node 生成引擎（无 Vue，可独立测）
│   │   ├── config.js        # env/CLI 解析、常量（对齐现 make-repo.py 契约）
│   │   ├── util.js          # execFile、sha256/md5/sha1、写文件工具
│   │   ├── version.js       # dpkg 版本比较（逐逻辑照搬 _verrevcmp/vercmp）
│   │   ├── packages.js      # 发现包/filesFor/payloadFor/installedSize/entryDict
│   │   ├── build.js         # buildEop（调 eop-build）、去重、增量写
│   │   ├── indexer.js       # Packages(deb822)+Packages.json/Sources/Contents/by-hash
│   │   ├── release.js       # Release/InRelease：SHA256+MD5Sum+SHA1、每-arch Release、.gz/.xz
│   │   ├── signing.js       # gpg 密钥/签名
│   │   └── emit.js          # 导出 site-data.json（包清单 + 目录树）
│   ├── site/                # ★ Vue3 + Nuxt 渲染层
│   │   ├── app.vue  layouts/default.vue
│   │   ├── components/      # PackageTable.vue / DirListing.vue / ArchTabs.vue / Breadcrumbs.vue
│   │   ├── pages/index.vue  pages/[...slug].vue  error/404
│   │   ├── composables/useSiteData.ts
│   │   └── assets/css/site.css
│   └── cli.js               # 编排：core 生成 → 写 site-data → nuxt generate → 归位
├── scripts/publish-r2.sh     # 沿用
├── make-repo.sh              # 兼容包装：exec node src/cli.js "$@"
├── legacy/                   # 旧 make-repo.py / landing.py 存档（不再用于构建）
└── tests/                    # node --test
```

### 3.4 构建流水线（一次 `npm run build`）
```
src/cli.js:
  1) core: 读 pkgs/，调 eop-build 打 .eop → pool/
  2) core: 生成 Packages(deb822)+Packages.json / Sources / Contents / by-hash /
           Release(+MD5Sum+SHA1+SHA256, .gz+.xz) / 每-arch Release
  3) core: 导出 site-data.json（包清单 + 目录树）
  4) nuxt generate: 读 site-data.json，预渲染所有路由 → 静态 HTML
  5) 归位合并：站点根(index/404/repo.pub) + 各源树(dists/pool/目录页)
```
产物 `/tmp/site2/`：
- `index.html 404.html repo.pub repo.pub.fpr` → **Pages**
- `eworkos/{dists,pool,index.html…}` → **R2 前缀 eworkos/**
- `eworkos-ports/{…}` → **R2 前缀 eworkos-ports/**

**分界**：Vue 只渲染"人看的页面"；`dists/ pool/ Packages* Release*` 由 core 直接写（与现在一致）。

### 3.5 数据模型（core → Vue）
`site-data.json`：`{ meta, packages[], trees: { eworkos: {dirs:{…}}, eworkos-ports:{…} } }`。渲染层只读它；不碰 apt 数据文件。

### 3.6 部署映射（自包含静态站，托管可选）
**产物是完全自包含的静态目录**，任何静态托管都能直接整目录部署：

- **最简**：把整个 `site2/` 目录（`index.html / 404.html / repo.pub* / eworkos/ / eworkos-ports/` 全在一起）直接投到任意静态托管（CF Pages / GitHub Pages / eo pages），即可工作——不依赖 R2、不依赖 Worker。
- **可选优化（当前线上用的）**：把首页/404/repo.pub 放 Pages、两棵源树放 R2、Worker 把 `/eworkos*` 路由到 R2（增量 sync、对象级缓存）。这是**发布方式的优化**，不是产物要求；去掉它，产物照样能整目录静态部署。

### 3.7 验收标准
1. 结构等价：产物文件集合与现版一致（`dists/ pool/ index.html` 齐）。
2. apt 可用：临时 `sources.list` 指向本地源，`apt-get update` 成功、`apt-cache policy` 读得到包。
3. 页面正确：预渲染出全部目录页；数据与 site-data 一致；真 404 生效。
4. 静态服务器抽检：逐页可访问、抽查 `.eop` 下载 200。
5. ept 回归：`Packages.json` 仍在，现有 ept 不改也能 update/install。
6. `npm test` 通过。

> 不追求与旧 Python 产物逐字节相同（Vue HTML 结构不同）；以"结构/内容等价 + apt/ept 双可读"为准。

### 3.8 迁移步骤
1. 搭 Nuxt3 + core 骨架（`npm i` 走国内镜像）。
2. 移植 core（version→packages/build/indexer/release/signing），对 `/tmp/site-ref-before`(旧 70 文件) 做数据层等价比对（`dists/ pool/ Packages* Release*` 可逐字节/内容比）。
3. 写 Vue 页面（首页/目录页/404），数据来自 site-data.json。
4. 打通 `npm run build`，`nuxt generate` 出全站。
5. apt 实测 + ept 回归。
6. `make-repo.sh` 切到 `node src/cli.js`；旧 Python 移 `legacy/`。

### 3.9 与 apt 对齐的缺口清单（本次 Node 版**必须写进去**）

来源：`/root/epkg-ept对齐dpkg-apt-单一权威版.md` §6「当前简化/不符」。**仓库/索引层**（生成器职责，Node 版必须做）：

| # | 现状（旧 Python 生成器） | 本次 Node 版要做 |
|---|---|---|
| A1 | 索引体是**私有 JSON**，不能与 apt 互操作 | ✅ 产出标准 **deb822** `Packages`/`Sources`（并保留 `Packages.json` 给 ept，双写） |
| A2 | 只有 `.gz`，无 `.xz` | ✅ 同时出 `.gz` 与 `.xz`，Release 两者都记账 |
| A3 | `Release` 只写 **SHA256**，无 MD5Sum/SHA1 | ✅ 写 `SHA256` + `MD5Sum`（+ 可选 `SHA1`；注：Debian 现行 Release 已无 SHA1，实测确认，故 SHA1 可略） |
| A4 | 无每-arch `binary-<arch>/Release`、无 `source/Release` | ✅ 每个 `binary-<arch>/` 与 `source/` 各写一个 `Release`（Architecture/Archive/Component + 索引校验和） |
| A5 | 无 `Contents-<arch>.gz` | ✅ 补 `Contents-<arch>` 的 `.gz`（且 deb822 化的 Contents 可选） |
| A6 | 包格式 ustar+manifest.json+**仅 gzip** | 生成器侧保持现状（.eop=gzip），可另议 .zst；本版不强制 |
| A7 | `Date` 无 Valid-Until 一致性、无未来拒绝 | ✅ Release 写 `Date`+`Valid-Until`（已实现，保持一致） |

> 其余 §6 项属于 **ept/epkg 客户端行为**（输出形状、退出码、事务、statoverride、Replaces、网络重试、PGP 策略、search regex 等），**不归源站生成器**，已在 E 系列工作包里处理，不列入本重构。
> 实现时机：E13（Python 版）正在验证 deb822/.xz/每-arch Release 的确切结构 → Node 版**照搬其验证过的结构**。


### 3.10 E13 已验证结论（Node 版照搬）
- deb822 与 JSON **不能共用 `Packages`**（apt 校验"解压后字节==plain 名 hash"）；采用 `Packages`(deb822)+`Packages.json`(ept) 双写，两者都进 Release 校验和/ by-hash。E13 提供 `INDEX_FORMAT=json` 兼容开关（默认 deb822）。
- 关系必须规范化：`lua>=5.4` → `lua (>= 5.4)`（apt 拒绝紧凑写法），保留 `:arch`/`[..]`/`<..>`。
- 每 `binary-<arch>/`、`source/` 各写 `Release`；suite Release 含 MD5Sum+SHA1+SHA256 + Valid-Until。
- 新增 `Packages.xz`/`Sources.xz`、`Contents-<arch>.gz`。
- **（已实现，2026-12）apt 对齐补充 4 项**：
  - `.zst` 兄弟文件：`Packages`/`Sources`/`Contents-<arch>`/`Translation`/`Commands`/`Components` 除 `.gz`/`.xz` 外再出 `.zst`（解压内容与 plain 逐字节相同），同样计入 Release 与 by-hash。`NO_ZST=1` 关闭；`.zst` 失败仅告警跳过。
  - i18n 位置修正：`Translation-<lang>` 移到 `dists/<suite>/<component>/i18n/`（Debian 布局，apt 取得到），出 `.xz`/`.gz`/`.zst`；套件根 `i18n/` 不再生成。内容为 manifest 的 `description`/`description_<lang>`（无翻译即英文原文，不伪造）。
  - cnf：`<component>/cnf/Commands-<arch>`（`.gz`/`.xz`/`.zst`），格式为 command-not-found 的 tag 文件（`suite/component/arch` 头 + 每包 `name/version/commands`），命令取自包文件清单中 `usr/bin|usr/sbin|bin|sbin` 下带可执行位的文件 basename，按 command 排序。
  - dep11：`<component>/dep11/Components-<arch>.yml(.gz/.xz/.zst)`，**无真实 AppStream 数据**，仅生成合法 DEP-11 头的**空目录占位**（不伪造 Component 条目）。
- **apt 实测要点**：架构名是自定义 `x86_64`/`aarch64`（非 amd64），验证需 `-o APT::Architecture=x86_64 -o APT::Architectures::=x86_64` + `signed-by=<导出keyring>` + `-o APT::Sandbox::User=root`；已实测 `apt-cache policy lua` → Candidate 5.4.7、`gpgv` Good signature。

---

## 四、已定档（原待定项，现全部拍板）

- **T1=A**：目录页用 **Nuxt 预渲染动态路由**（`pages/[...slug].vue`，路由由 core 枚举注入 `prerender.routes`）。
- **T2=复用**：抽通用 `PackageTable`/`DirListing` 组件，首页与目录页共用。
- **T3=接受**：`Packages`(deb822) + `Packages.json`(ept) 双写。
- **T4**：Nuxt `.output/public` + core 数据文件最后合并归位到 `site2/`（既定做法）。

---

## 五、风险 / 待办
- **构建期联网**：`npm i nuxt vue` 走国内镜像；CI 需预置 node_modules。
- **.gz/.xz 字节确定性**：以"解压内容一致"为准；`by-hash` 文件名可能变（可接受）。
- **目录页随包增长**：预渲染路由线性增加构建时间（可接受）。
- **deb822 双写**：与 E13（Python 版验证 deb822/.xz 结构）结果对齐后照搬。
- **既有 `.pyc`**：`repo/__pycache__` 被 git 跟踪，重构时顺手清理。

---

## 六、当前进度
- ✅ 设计文档成套，1–10 决策全部定稿（T1=A/T2=复用/T3=接受）。
- 🔄 已按此派 agent 开始实施 Node 重构。
- 🔄 并行：W13（假成功修正）/ E13（仓库元数据 deb822·xz）仍在跑；E13 结论喂给 core 层。
- 🔄 并行：W13（假成功修正）/ W11（POSIX 子系统）/ E13（仓库元数据 deb822·xz）三个 agent 正在跑，与源站重构互不影响；E13 的结论会喂给 core 层。
