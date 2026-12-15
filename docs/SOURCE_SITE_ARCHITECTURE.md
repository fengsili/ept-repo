# EwokOS 源站架构设计（R2 存储 + Pages 界面 + Worker 路由）

> 状态：**已落地并线上验证**（2026-12-15 实测）。
> 本文描述 ept 源站（软件仓库站点）当前的部署架构、数据分层、构建与发布流程、以及验证清单。
> 不含任何凭据值；凭据仅从环境变量/`/root/keys/*` 运行时载入。
> 相关历史设计：`doc/SITE_STRUCTURE_V2.md`（split 布局与目录页）、`doc/EPT_SOURCES_DESIGN.md`（deb822 源）、`DEPLOY.md`（Pages 过渡部署）。

---

## 0. 一句话架构

**Cloudflare R2 储存桶放"软件 + 仓库元数据"，Cloudflare Pages 放"界面"（落地页），一条 Worker 路由把 `/eworkos`、`/eworkos-ports` 反代到 R2。** 三者共同组成源站，对外只暴露一个域名 `https://eop.eworkos.cc`。

```
                        ┌──────────────────────────── eop.eworkos.cc (单域名) ───────────────────────────┐
   浏览器 / ept 客户端 ──┤                                                                                │
                        │  /              ──► Cloudflare Pages 项目 eop  ──  index.html(落地页)/404.html/repo.pub │
                        │  /eworkos/*      ──► Worker "eop-r2-router" ──► R2 桶 eop-repo 前缀 eworkos/           │
                        │  /eworkos-ports/* ─► Worker "eop-r2-router" ──► R2 桶 eop-repo 前缀 eworkos-ports/     │
                        └────────────────────────────────────────────────────────────────────────────────┘
```

---

## 1. 分层职责

| 层 | 承载 | 具体实现（现状） |
|---|---|---|
| **存储层** | 软件包 `.eop`、仓库元数据（`dists/`：Packages/Release/InRelease/by-hash/Contents/i18n）、目录页 `index.html` | Cloudflare **R2** 桶 `eop-repo`，前缀 `eworkos/`（x86_64）与 `eworkos-ports/`（aarch64） |
| **界面层** | 落地页（门户首页 / 包列表）、404 页、信任锚 `repo.pub(.fpr)` | Cloudflare **Pages** 项目 `eop`（`eop-6pw.pages.dev`） |
| **路由层** | 把两个源前缀反代到 R2；目录请求映射到 `index.html`；设置缓存头 | **Worker** `eop-r2-router`，绑定路由 `eop.eworkos.cc/{eworkos,eworkos-ports}(/*)`，R2 binding `BUCKET` |

> **设计取向**：界面（Pages 可版本化、原子部署）与数据（R2 增量 sync、对象级缓存）分离；路由层用一条轻量 Worker 把两者在同一域名下缝起来，使 URIs 保持 `https://eop.eworkos.cc/eworkos` 这种直观形式。

---

## 2. 线上实况（2026-12-15 核查）

### 2.1 域名与 DNS

| 记录 | 值 |
|---|---|
| `eop.eworkos.cc` | **CNAME → `eop-6pw.pages.dev`**（指向 Pages 项目） |

站点根 `https://eop.eworkos.cc/` 由 Pages 提供；`/eworkos*` 由 Worker 路由拦截（路由优先级高于 Pages 源）。

### 2.2 Worker 路由（zone `eworkos.cc`）

```
eop.eworkos.cc/eworkos        -> eop-r2-router
eop.eworkos.cc/eworkos/*      -> eop-r2-router
eop.eworkos.cc/eworkos-ports  -> eop-r2-router
eop.eworkos.cc/eworkos-ports/* -> eop-r2-router
```

Worker 逻辑（`eop-r2-router`）要点：

- `/eworkos`、`/eworkos-ports`（无尾斜杠）→ **301** 到带斜杠形式；
- 对象查找：先 `BUCKET.get(key)`；失败则尝试 `key + "/index.html"`（目录→目录页）；
- 缓存头：`dists/`、`pool/` 下的产物 `max-age=3600`；其它（含 `index.html`、`Packages*`）`max-age=300`；
- 未命中 → `404`。

### 2.3 R2 桶现状（`eop-repo`）

| 前缀 | 对象数 | 内容 |
|---|---|---|
| `eworkos/` | ~85 | `dists/`（含 by-hash、Contents、i18n、InRelease）、`pool/`（.eop）、各目录 `index.html`、`repo.pub(.fpr)` |
| `eworkos-ports/` | ~83 | 同上，aarch64 |
| `backup/` | — | 历史备份（与线上服务无关） |
| 根 `dists/`、`pool/` | 0 | 已不存在（旧 flat 根路径已下线） |

### 2.4 Pages 项目

- 项目名 `eop`，子域 `eop-6pw.pages.dev`，自定义域 **`eop.eworkos.cc`（active）**；
- 产出：落地页 `index.html`、`404.html`、`repo.pub`、`repo.pub.fpr`。

### 2.5 线上行为实测

| 请求 | 结果 |
|---|---|
| `GET /` | 200，落地页 HTML（`<title>EwokOS — package repository</title>`） |
| `GET /repo.pub` / `/repo.pub.fpr` | 200 |
| `GET /nonexistent-xyz` | **404**（真 404，非 SPA 兜底） |
| `GET /eworkos` | **301** → `/eworkos/` |
| `GET /eworkos/` | 200（目录页） |
| `GET /eworkos/dists/stable/Release` | 200 |
| `GET /eworkos/pool/main/l/lua/lua_5.4.7_x86_64.eop` | 200，`content-type: application/x-tar`，`cache-control: public, max-age=3600` |
| `GET /eworkos-ports/` | 200 |

---

## 3. 数据布局（每棵源树内部）

`eworkos/`、`eworkos-ports/` 各自是一棵**完整、自洽**的 apt 风格源树（详见 `doc/SITE_STRUCTURE_V2.md` §1）：

```
eworkos/                       # base = https://eop.eworkos.cc/eworkos
├── index.html                 # 目录页（Worker 在 /eworkos/ 时返回）
├── repo.pub / repo.pub.fpr    # 与站点根同字节的信任锚副本（ept 取 <base>/repo.pub）
├── dists/stable/
│   ├── InRelease / Release / Release.gpg   # 每次重签；Architectures 只列本树架构
│   ├── Contents-x86_64                     # 文件→包 反查
│   ├── main|contrib/binary-x86_64/{Packages,Packages.gz,by-hash/...}
│   ├── main|contrib/source/{Sources,Sources.gz}
│   └── i18n/Translation-<lang>
└── pool/<comp>/<letter>/<name>/<name>_<ver>_<arch>.eop
```

- **架构归属**：`architecture: any` 的包按架构分别进两树；`architecture: all` 的包两树各一份（字节相同）；固定架构的包只进对应树。
- **包下载地址**：`Packages` 中每个包的 `url` 是**绝对地址**（构建时按各自树前缀烘焙，如 `https://eop.eworkos.cc/eworkos/pool/...`），客户端直接 GET。

---

## 4. 客户端配置（设备端）

每台设备按自身架构写一个 deb822 源文件（细节见 `doc/EPT_SOURCES_DESIGN.md`）：

x86_64：
```ini
# /etc/epkg/sources.d/eworkos.sources
Types: deb
URIs: https://eop.eworkos.cc/eworkos
Suites: stable
Components: main contrib
Architectures: x86_64
Signed-By: /etc/epkg/repo.pub
```

aarch64：
```ini
# /etc/epkg/sources.d/eworkos-ports.sources
Types: deb
URIs: https://eop.eworkos.cc/eworkos-ports
Suites: stable
Components: main contrib
Architectures: aarch64
Signed-By: /etc/epkg/repo.pub
```

信任锚：`<base>/repo.pub`（两树各有一份，与站点根同字节；同一把签名密钥）。

---

## 5. 构建与发布流程

### 5.1 构建（生成静态站点目录）

```sh
cd /root/ept-repo
rm -rf /tmp/site2
REPO_BASE="https://eop.eworkos.cc" EOP_BUILD=/tmp/eop-build \
ARCHES="x86_64 aarch64" CHANNELS="stable" COMPONENTS="main contrib" \
    python3 make-repo.py /root/ept-repo /tmp/site2 --split-arch
```

产物（split 布局）：
```
/tmp/site2/
├── index.html  404.html  repo.pub  repo.pub.fpr     # → Pages（界面层）
├── eworkos/        …（x86_64 源树，含 dists/ pool/ 目录页）   # → R2 前缀 eworkos/
└── eworkos-ports/  …（aarch64 源树）                         # → R2 前缀 eworkos-ports/
```

### 5.2 发布界面层（Pages）

把站点根三件（`index.html`、`404.html`、`repo.pub`、`repo.pub.fpr`）部署到 Pages 项目 `eop`：

```sh
npx -y wrangler pages deploy /tmp/site2 --project-name=eop --commit-dirty=true
```

> 也可用 Dashboard「Workers & Pages → eop → Create deployment → Upload assets」。
> 部署是**整目录新版本、原子切换**；根目录只应保留 `index.html/404.html/repo.pub/repo.pub.fpr`（`make-repo.py` 末尾有白名单守卫会拦截多余根条目）。

### 5.3 发布存储层（R2）

把两棵源树增量同步到 R2（S3 兼容，`aws s3 sync --delete` 按前缀作用域安全）：

```sh
set -a; . /root/keys/r2_key.txt; set +a    # AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / R2_ENDPOINT / R2_BUCKET
SITE=/tmp/site2
aws s3 sync "$SITE/eworkos"       "s3://$R2_BUCKET/eworkos"       --delete --endpoint-url "$R2_ENDPOINT"
aws s3 sync "$SITE/eworkos-ports" "s3://$R2_BUCKET/eworkos-ports" --delete --endpoint-url "$R2_ENDPOINT"
```

或使用封装脚本 `publish-r2.sh --site /tmp/site2 [--dry-run]`。

### 5.4 顺序建议

1. 先 `5.3` 同步 R2（让新包/新索引先到位）；
2. 再 `5.2` 部署 Pages（落地页展示最新包列表）。
两者互不阻塞；`Release/InRelease` 每次构建都会重签，所以两处需来自**同一次构建**的产物，避免版本错位。

---

## 6. 为什么这样分层（设计取舍）

| 维度 | R2 存软件 + Pages 出界面（本方案） | 全部塞 Pages（早期/降级方案） | 全部塞 R2 + R2 自定义域 |
|---|---|---|---|
| 增量发布 | R2 `sync` 增量、对象级缓存 | 每次整目录新部署 | 增量 |
| 首页可版本化 | Pages 支持部署历史/回滚 | 支持 | 不适用 |
| 同域名 + 干净 URI | ✅ Worker 路由无感 | ✅ | ❌ 前缀重复或拆子域 |
| 缓存粒度 | 包/索引可长缓存 | 统一 | 包可长缓存 |
| 复杂度 | 中（多一条 Worker） | 低 | 低 |

结论：当前需求（单域名、`/eworkos`、增量、界面可回滚）下，"R2 数据 + Pages 界面 + Worker 路由"最贴合。

---

## 7. 运维与安全

- **凭据**：`/root/keys/r2_key.txt`（R2 S3 token 与 endpoint/bucket）、`/root/keys/cf_key.txt`（Cloudflare API email/key）。**不入库、不打印、不硬编码**；发布时 `set -a; . <文件>; set +a` 载入环境。
- **签名密钥**：`signing/gnupg`（OpenPGP 私钥，**严禁**上传 R2/Pages，已在 `.gitignore` 忽略）；只发布公钥 `repo.pub(.fpr)`。
- **缓存**：`pool/`、`dists/` 下内容寻址文件长缓存（1h）；`index.html`、`Packages*` 短缓存（5min）。若需强制刷新，可用版本化文件名或改 Worker 的 max-age。
- **回滚**：
  - 界面：Pages Dashboard 回退到上一个 deployment。
  - 数据：R2 保存旧构建或按前缀反向 `sync`；`backup/` 前缀可留档。

---

## 8. 验证清单（部署后）

设 `B=https://eop.eworkos.cc`：

```sh
curl -s -o /dev/null -w '%{http_code}\n' $B/                                   # 200 落地页
curl -s -o /dev/null -w '%{http_code}\n' $B/repo.pub                           # 200
curl -s -o /dev/null -w '%{http_code}\n' $B/repo.pub.fpr                       # 200
curl -s -o /dev/null -w '%{http_code}\n' $B/nonexistent-xyz                    # 404（真 404）
curl -s -o /dev/null -w '%{http_code}\n' $B/eworkos                            # 301 → /eworkos/
curl -s -o /dev/null -w '%{http_code}\n' $B/eworkos/                           # 200 目录页
curl -s -o /dev/null -w '%{http_code}\n' $B/eworkos/dists/stable/Release       # 200
curl -s -o /dev/null -w '%{http_code}\n' $B/eworkos/pool/main/l/lua/lua_5.4.7_x86_64.eop  # 200
curl -s -o /dev/null -w '%{http_code}\n' $B/eworkos-ports/                     # 200
# ept 客户端联调：
#   /etc/epkg/sources.d/*.sources 指向对应 URI，ept update && ept install <pkg>
```

---

## 9. 待办 / 演进方向

- **内容寻址与缓存**：`by-hash/` 已实现；后续可给 `pool/` 包名加内容哈希后缀，配合 `immutable` 缓存。
- **多 channel**：目前 `stable` 单频道；拓展 `testing` 时按 `dists/<channel>/` 平行即可。
- **CI 化**：把「构建 → R2 sync → Pages deploy」做成一条可重复流水线（`make-repo.py` 已确定性，`sync --delete` 幂等）。
- **生成器工程化**：当前生成器为 Python 脚本；重构为模块化项目（详见后续独立文档），本架构不变。
- **健康检查/监控**：对上述验证清单做定时探测（外部 uptime 监控）。
