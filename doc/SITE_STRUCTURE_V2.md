# 源站路径结构 V2：按架构拆分 + 目录页 + 对象存储发布

> 记录时间：2026-12-11。状态：**设计 + 部分实施**（构建侧已实现并本地验证；发布侧仅提供脚本，**未执行部署**）。
> 相关：`SITE_VS_ALIYUN.md`（结论不变，本文另开）、`REPO_LAYOUT.md`、`EPT_SOURCES_DESIGN.md`、`DEPLOY.md`。
> 硬边界：本文只写命令形式，不含任何凭据值；不触碰 `/dev/*`、QEMU、`projects/epkg`；不执行任何部署。

## 0. 目标（用户需求）

1. 源站首页 `eop.fanqie.mom` **不动**（保留现有落地页）。
2. 新增 `eop.fanqie.mom/eworkos` 作为 **x86_64 源**，页面改为**目录页**（可点击下载，类似 `https://mirrors.aliyun.com/ubuntu/`）。
3. 新增 `eop.fanqie.mom/eworkos-ports` 作为 **arm 架构源**，同样目录页。
4. 静态发布改走**对象存储**（Cloudflare R2，S3 兼容），不再每次全量删除重建。
5. **旧路径（根下 `dists/`、`pool/`）一并去掉**，只保留 `/eworkos` 与 `/eworkos-ports`。

当前构建产物（`/tmp/site-ready`）是「单树多架构」：`dists/stable/<comp>/binary-{x86_64,aarch64}/` + `pool/`，全部堆在根。V2 改为「按架构分树」，每棵树是自洽的 apt 源。

---

## 1. 目标目录结构

### 1.1 完整树

```
eop.fanqie.mom/                          # 站点根（落地页仍由 Pages 提供，内容不变）
├── index.html                           # 现有落地页（不动；不生成目录列表）
├── 404.html                             # 真 404
├── repo.pub                             # 信任锚（根，供落地页 /repo.pub 链接）
├── repo.pub.fpr                         # 指纹
│
├── eworkos/                             # ★ x86_64 源   base = https://eop.fanqie.mom/eworkos
│   ├── index.html                       # 目录页（可点击下载）
│   ├── repo.pub                         # 与根同字节的副本（客户端取 <base>/repo.pub）
│   ├── repo.pub.fpr
│   ├── dists/
│   │   ├── index.html
│   │   └── stable/
│   │       ├── index.html
│   │       ├── InRelease                # clearsigned（每次重签）
│   │       ├── Release                  # 只列 x86_64 相关索引
│   │       ├── Release.gpg              # detached 签名
│   │       ├── Contents-x86_64          # file -> package
│   │       ├── i18n/
│   │       │   ├── index.html
│   │       │   └── Translation-<lang>
│   │       ├── main/
│   │       │   ├── index.html
│   │       │   ├── binary-x86_64/
│   │       │   │   ├── index.html
│   │       │   │   ├── Packages
│   │       │   │   ├── Packages.gz
│   │       │   │   └── by-hash/
│   │       │   │       ├── index.html
│   │       │   │       ├── SHA256/<hex>       (每个索引文件的不可变副本)
│   │       │   │       └── MD5Sum/<hex>
│   │       │   └── source/
│   │       │       ├── index.html
│   │       │       ├── Sources
│   │       │       └── Sources.gz
│   │       └── contrib/  … 结构同上（binary-x86_64 / source）
│   └── pool/
│       ├── index.html
│       └── <comp>/<letter>/<name>/
│           ├── index.html
│           └── <name>_<ver>_x86_64.eop     # 或 <name>_<ver>_all.eop（arch-independent）
│
└── eworkos-ports/                       # ★ aarch64 源  base = https://eop.fanqie.mom/eworkos-ports
    └── …（与 eworkos/ 完全同构，内容为 aarch64，Release 只列 aarch64 索引）
```

要点：

- **每棵树都是完整、自洽的 apt 源**：`dists/` 与 `pool/` 都在树根下，`Release` 的 `Architectures:` 只写该树一种架构（`x86_64` 或 `aarch64`），`Contents-<arch>` 也只放该架构。
- **架构归属**：
  - `architecture: any`（每架构单独构建，如 lua/python3/cc）→ 各自 `.eop` 分别进 `eworkos/` 与 `eworkos-ports/`。
  - `architecture: all`（架构无关，如 hello）→ **两棵树各一份**，文件名 token 为 `all`，两处字节完全相同（可去重存储，见 §3）。
  - 固定某架构的包只进对应树。
- **共享文件 / 钥匙**：**两源共用一个 OpenPGP 签名密钥**（同一 `repo.pub`，同一指纹）。为保证客户端能取到信任锚：
  - `repo.pub` / `repo.pub.fpr` 放**站点根**（落地页 `/repo.pub` 用）；
  - **同时**在 `eworkos/repo.pub`、`eworkos-ports/repo.pub` 各放一份**同字节副本**——因为 `ept` 的信任锚路径是 `<base>/repo.pub`，而 split 后 `base` 已含 `/eworkos`（`ept_main.c`：`snprintf(url,"%s/repo.pub",base)`）。三处字节一致，仍是「一把钥匙」。

### 1.2 客户端配置

设备端 `/etc/epkg/sources.d/` 下按架构各放一个 deb822 文件（格式见 `EPT_SOURCES_DESIGN.md`）。

x86_64 设备：

```ini
# /etc/epkg/sources.d/eworkos.sources
Types: deb
URIs: https://eop.fanqie.mom/eworkos
Suites: stable
Components: main contrib
Architectures: x86_64
Signed-By: /etc/epkg/repo.pub
```

arm（aarch64）设备：

```ini
# /etc/epkg/sources.d/eworkos-ports.sources
Types: deb
URIs: https://eop.fanqie.mom/eworkos-ports
Suites: stable
Components: main contrib
Architectures: aarch64
Signed-By: /etc/epkg/repo.pub
```

说明：

- `ept` 的架构来自编译期 `EPT_ARCH`，实际只会去取 `binary-<自己的arch>/Packages`；因此即使误把两源都写上，缺该架构索引的源会被跳过（前提是客户端按 `Architectures:`/自身架构过滤）。**推荐按设备架构只写一个源**，最清晰。
- 包的下载地址是 Packages 里 `url` 字段的**绝对地址**（构建时按各自树前缀烘焙：`…/eworkos/pool/…` 与 `…/eworkos-ports/pool/…`），客户端直接 GET，不需要相对拼接。
- 旧的 `/etc/epkg/repo.conf`（单行 base URL）仍可用作回退，但 base 需指向**某一棵树**（如 `https://eop.fanqie.mom/eworkos`），不能再指根（根下已无 `dists/`）。

### 1.3 为什么「拆树」而不是「单树用 `[arch=]` 过滤」

Debian/Ubuntu 用单树 `binary-<arch>` + 客户端 `[arch=...]` 过滤（见 `REPO_LAYOUT.md`）。V2 选择「按架构独立成树」是**用户明确要求**的产品选择，取舍：

| 维度 | 单树多架构（现状 flat） | 拆树（V2 split） |
|---|---|---|
| 语义 | 与 Debian 完全一致 | 每树一架构，更像「两个独立源」 |
| 页面对应 | 一个源页，内部混排两架构 | `/eworkos`、`/eworkos-ports` 各一个目录页，直观 |
| 客户端配置 | 一个 URI + `[arch]` | x86/arm 各一个 URI，简单 |
| 冗余 | 无 | `all` 包两树各一份（很小） |
| Release 体积 | 一份含两架构索引 | 每树只含本架构，更小 |

现状 `make-repo.py` 的单树实现保留为 `--layout=flat`（兼容旧脚本/回滚），V2 用 `--split-arch`。

---

## 2. 目录页生成方案

### 2.1 目标

`/eworkos`、`/eworkos-ports` 及其下所有目录都能像阿里云镜像那样**直接浏览、点击下载**：目录在前、文件在后，列出名称 / 大小 / 修改时间，可点击进入子目录或下载文件。

### 2.2 生成时机与算法

在 `make-repo.py` 中，**所有 `dists/`、`pool/`、签名、`repo.pub` 写完之后**，从 `OUT` 根开始**递归遍历**，对**每个含内容的目录**写一个 `index.html`：

```
for dirpath in bottom-up walk(OUT):
    entries = 列出 dirpath 的直接子项（目录 + 普通文件）
    跳过 dirpath 自己的 index.html（不列它自己）
    写 dirpath/index.html = render_dirlisting(...)
```

规则（与需求逐条对应）：

1. **不覆盖根 `index.html`（落地页）**：遍历**跳过 OUT 根目录**，根仍保留 `landing.render()/render_404()` 产出的落地页与 404。
2. **`index.html` 自己不出现在列表里**：生成某目录列表时排除名为 `index.html` 的项（否则每次重生成会自我引用）。
3. **`.gz` / `by-hash` 也列**：不做任何后缀过滤，`Packages.gz`、`by-hash/SHA256/<hex>` 等原样列出（`by-hash/SHA256/` 目录本身也有 index.html）。
4. **目录在前、文件在后**；目录项带尾斜杠、大小显示 `—`；文件显示人类可读大小 + UTC 修改时间（`YYYY-MM-DD HH:MM`）。
5. **页面自包含**：单文件 HTML，内联全部 CSS，无外部 JS/CSS/字体/分析；沿用 `landing.py` 的暗色/亮色主题变量（`--bg`/`--fg`/`--accent`…，见 `landing.py` 的 `:root`）。为适配目录页，增加 `--fg` 作为 `--text` 的别名，表格沿用 `--bg-elev`/`--border`/`--mono`。
6. **面包屑 + 返回上级**：顶部显示从站点根（`/`）到当前目录的路径链，`..` 回上级，便于从深目录（如 `pool/main/l/lua/`）回到 `eworkos/`。

新增 API（`landing.py`）：

```python
render_dirlisting(meta, dirpath_rel, entries) -> str
#   meta: {"label": "...", "home_href": "/", "source_href": "/eworkos"}
#   dirpath_rel: 当前目录相对站点根的路径，如 "eworkos/dists/stable"
#   entries: [{"name","is_dir","size","mtime"}...]  由 make-repo.py 用 os.scandir 采集
```

### 2.3 会不会污染 apt？

`Release`/`InRelease` 在**目录页之前**生成，且其索引文件遍历**排除 `index.html`**（与排除 `by-hash`、`Release*` 同理）。因此：

- `Release` 的 `SHA256:` 列表**不含** `index.html`（它不是 apt 索引）；
- 客户端 `ept` 只按路径取 `dists/.../Packages` 等，多余的 `index.html` 不影响；
- 唯一副作用是 `dists/` 内多出一些 `index.html` 静态文件，属无害冗余，阿里云对目录也返回 HTML。

### 2.4 风格参照

参照阿里云/nginx autoindex 的**简洁表格**：无圆角装饰、等宽数字、目录名高亮为主色。但配色套用我们的暗色主题变量（不引入外部资源），保持与落地页一致的观感。

---

## 3. 增量发布方案（R2）

### 3.1 Bucket 结构：单 bucket、两前缀（推荐）

```
bucket: eop-repo
├── eworkos/…            # 对应本地 /tmp/site2/eworkos
└── eworkos-ports/…      # 对应本地 /tmp/site2/eworkos-ports
```

**为什么单 bucket 两前缀**（而非两个 bucket）：

- **同信任域、同生命周期策略**：一把钥匙、一套 CORS/缓存规则，运维面更小。
- **一次账号、两次前缀 sync**即可；`aws s3 sync --delete` 天然**按前缀作用域**，`eworkos/` 的 sync 不会误删 `eworkos-ports/`。
- 需要隔离时（例如给 ports 单独生命周期/权限），R2/S3 都支持**按前缀设置 lifecycle / 访问策略**，仍不必拆 bucket。

若未来两源访问模式差异极大（不同 CDN、不同缓存 TTL），再拆两个 bucket 亦可；当前不必要。

> 根落地页（`index.html`/`404.html`/`repo.pub`）**不入 R2**，仍由现有 Cloudflare Pages 提供（满足「首页不动」）。R2 只承载两个源前缀。

### 3.2 发布命令

```sh
# 凭据全部来自环境变量，绝不写死（值不在本仓库）
export AWS_ACCESS_KEY_ID=...          # R2 access key id
export AWS_SECRET_ACCESS_KEY=...      # R2 secret
export R2_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com"
export R2_BUCKET="eop-repo"

SITE=/tmp/site2
aws s3 sync "$SITE/eworkos"        "s3://$R2_BUCKET/eworkos"        --delete --endpoint-url "$R2_ENDPOINT"
aws s3 sync "$SITE/eworkos-ports"  "s3://$R2_BUCKET/eworkos-ports"  --delete --endpoint-url "$R2_ENDPOINT"
```

封装为 `repo/publish-r2.sh`（见 §7，含 `--dry-run`）。

**为什么 `--delete` 是安全的**：

- 本地构建产物是**完整镜像**（每次 `make-repo.py` 产出的是全量、确定性的目录树；`--incremental` 只是省去重写未变文件，产物仍是完整集，且会裁剪残留，见 §3.3）。
- `--delete` 只会删除「远端该前缀下、本地已不存在」的对象——正是被撤下的包/旧索引，应当消失。
- 作用域限定在**单个前缀**内，不波及其他对象；且发布前可先 `--dry-run` 预览。

### 3.3 避免「每次全量重建/删除重建」

两层：

**(a) 构建侧 `--incremental`**（`make-repo.py`）：

- 不再 `rmtree(OUT)`；保留已有树。
- 写每个产物前算 `sha256`：
  - `.eop`：`eop-build` 输出是**确定性**的（同一 payload 两次构建 sha256 相同，已实测），因此把新构建产物与目标文件比较，**相同则跳过写入**（省去 31MB 级别的重写）。
  - `Packages`/`Packages.gz`/`Sources*`/`Contents*`/`Translation-*`：先序列化到内存，与磁盘现有文件比较 sha256，相同跳过。
  - `by-hash/*`：内容寻址（文件名即哈希），天然幂等。
- **`Release` / `InRelease` 必须重签**：含 `Date:`/`Valid-Until:`，每次都会变；这两个（及 `Release.gpg`）总是重新生成并签名。
- 构建结束按「本次期望写出的文件集合」裁剪 `dists/`、`pool/` 下的**残留旧文件**，确保本地树 == 一次全量构建的结果（否则 `--delete` 无法清远端残留）。

**(b) 发布侧 `sync --delete`**：只上传/删除差异对象（S3 sync 按 size/mtime/etag 判断），不重传未变对象。

### 3.4 自定义域 / 路由：把 `/eworkos/*` 指向 R2

站点根 `eop.fanqie.mom` 已绑 Cloudflare Pages（落地页）。要让 `https://eop.fanqie.mom/eworkos/...` 由 R2 提供，两种方案：

**方案 A（推荐）：Worker 路由按路径反代到 R2**

- 在同 zone（`eop.fanqie.mom`）添加一个 Worker 路由：`eop.fanqie.mom/eworkos/*` 与 `eop.fanqie.mom/eworkos-ports/*`。
- Worker 收到请求 → 用 `env.BUCKET.get(key)`（R2 binding）取对象 → 返回，附带正确 `Content-Type`；`index.html` 用于目录请求。
- **优点**：URIs **完全不变**（`https://eop.fanqie.mom/eworkos`），与用户需求一字不差；根落地页仍由 Pages 服务；单域名单证书；Worker 路由优先于 Pages 匹配同路径，无需改 Pages。
- **取舍**：多一个极轻 Worker（每请求一次 handler，免费额度足够）；需在 Dashboard 绑定 R2 bucket 到 Worker。

**方案 B：R2 直接绑定自定义域 `eworkos.fanqie.mom`**

- R2 bucket 绑定自定义域，如 `eworkos.fanqie.mom`（bucket 根）。
- 此时对象键 `eworkos/dists/...` 暴露为 `https://eworkos.fanqie.mom/eworkos/dists/...`（前缀重复，别扭）；或改用**每源一个 bucket** 让域名根即源根。
- **优点**：无 Worker，纯静态、最低成本。
- **取舍**：域名与路径不美观（要么 URIs 变成 `eworkos.fanqie.mom/eworkos`，要么拆成两 bucket）；且不再与 `eop.fanqie.mom` 同域，客户端要换域名。

> 结论：若要求 URIs 严格为 `eop.fanqie.mom/eworkos`（本需求如此），**选方案 A**。若接受换子域、追求零 Worker，选方案 B + 两 bucket（`eworkos.fanqie.mom` / `eworkos-ports.fanqie.mom`，各自 URI 为域名根）。

### 3.5 降级方案：R2 不可用时回退 Pages + wrangler

R2 尚未启用（API 返回 `Please enable R2 through the Cloudflare Dashboard`）。**在用户开通 R2 之前**，可用原有 Pages 路径发布（仍支持新目录结构，只是发布方式不同）：

```sh
# 构建（split 新布局）
rm -rf /tmp/site2
REPO_BASE="https://eop.fanqie.mom" EOP_BUILD=/tmp/eop-build \
ARCHES="x86_64 aarch64" CHANNELS="stable" COMPONENTS="main contrib" \
    python3 repo/make-repo.py /root/ewo/repo /tmp/site2 --split-arch

# 发布（整目录新部署；凭据从环境/密钥文件运行时载入，不写死）
npx -y wrangler pages deploy /tmp/site2 --project-name=eop --commit-dirty=true
```

- Pages 每次 deploy 是**整目录的一次新部署**（非「删除重建线上文件」，是生成新版本、原子切换），旧的多余文件自然消失；但它**不是增量上传**——每次都会处理完整目录。`wrangler` 内部对有内容寻址的资产有去重能力，但整体仍是「新部署」语义。
- 因此「真正增量、不整目录重传」只有 R2 `sync` 路径能实现；Pages 作为**过渡/降级**，功能完全可用。
- 两条路产出的 `/eworkos`、`/eworkos-ports` 结构一致，客户端配置不变。

---

## 4. 迁移步骤（从根下 flat → split）

**前提**：线上无真实设备依赖旧路径（源站刚上线，x86 测试设备走本地 `10.0.2.2:8088`），可一次性切换。

1. **构建新布局**（构建机）：
   ```sh
   rm -rf /tmp/site2
   REPO_BASE="https://eop.fanqie.mom" EOP_BUILD=/tmp/eop-build \
   ARCHES="x86_64 aarch64" CHANNELS="stable" COMPONENTS="main contrib" \
       python3 repo/make-repo.py /root/ewo/repo /tmp/site2 --split-arch
   ```
   （`--split-arch` 等价 `LAYOUT=split`；不加则 `flat` 兼容旧行为。）
2. **自检**（§5 清单前几条）。
3. **发布**：按 §3 选 A/B。发布只影响 `eworkos/`、`eworkos-ports/` 两个前缀；**根路径的 `dists/`、`pool/` 不再生成**，因此 R2/Pages 上它们随 `--delete`（或新部署）消失——满足「旧路径一并去掉」。
4. **客户端切配置**：设备端把 `/etc/epkg/sources.d/*.sources`（或 `repo.conf`）改成 §1.2 的新 URI。
5. **验证**（§5）。

**回滚**：保留旧构建（如 `/tmp/site-ready`，根下 flat）与旧配置备份。

- 回滚发布：对 R2 直接反向 `sync` 旧目录到原前缀，或用未加 `--delete` 的旧站点在新部署中恢复根 `dists/`、`pool/`（Pages 回滚到上一个 deployment 即可）。
- 回滚客户端：把 sources/`repo.conf` 改回 `https://eop.fanqie.mom`（指旧 flat 根）。
- 因为 `--split-arch` 与 `flat` 是同一脚本的两个模式，回滚构建只需去掉 `--split-arch`。

---

## 5. 验证清单（部署后 `curl`）

设 `B=https://eop.fanqie.mom`。

### 5.1 根 / 落地页（不变）

| 请求 | 期望 |
|---|---|
| `GET $B/` | 200，落地页 HTML（含 packages 表） |
| `GET $B/repo.pub` | 200，OpenPGP keyring（非 HTML） |
| `GET $B/repo.pub.fpr` | 200，40 hex 指纹 |
| `GET $B/nonexistent-xyz` | **404**（真 404，非 200 幽灵） |
| `GET $B/dists/stable/Release` | **404**（旧根路径已去掉） |
| `GET $B/pool/main/l/lua/…` | **404**（旧根路径已去掉） |

### 5.2 x86_64 源 `/eworkos`

| 请求 | 期望 |
|---|---|
| `GET $B/eworkos/` | 200，目录页 HTML（列出 `dists/`、`pool/`、`repo.pub`…） |
| `GET $B/eworkos/repo.pub` | 200，与根 `repo.pub` **同字节**（`cmp` 一致） |
| `GET $B/eworkos/dists/stable/InRelease` | 200，含 `Architectures: x86_64`（只一种）、`Valid-Until` |
| `GET $B/eworkos/dists/stable/main/binary-x86_64/Packages` | 200，含 lua×3、python3×3、hello |
| `GET $B/eworkos/dists/stable/main/binary-aarch64/Packages` | **404**（该树无 aarch64） |
| `GET $B/eworkos/dists/stable/contrib/binary-x86_64/Packages` | 200，含 cc、hello |
| `GET $B/eworkos/pool/contrib/c/cc/<cc>_x86_64.eop` | 200，`application/octet-stream`（非 HTML） |
| `GET $B/eworkos/pool/contrib/h/hello/hello_1.0.0_all.eop` | 200 |
| `GET $B/eworkos/dists/stable/main/binary-x86_64/` | 200，目录页列出 `Packages`、`Packages.gz`、`by-hash/` |

### 5.3 aarch64 源 `/eworkos-ports`

| 请求 | 期望 |
|---|---|
| `GET $B/eworkos-ports/` | 200，目录页 |
| `GET $B/eworkos-ports/dists/stable/InRelease` | 200，`Architectures: aarch64` |
| `GET $B/eworkos-ports/dists/stable/main/binary-aarch64/Packages` | 200，含 lua×3、python3×3、hello |
| `GET $B/eworkos-ports/dists/stable/main/binary-x86_64/Packages` | **404** |
| `GET $B/eworkos-ports/pool/main/l/lua/<lua>_aarch64.eop` | 200 |

### 5.4 签名有效性（部署前本地亦应过）

```sh
# InRelease 自校验（clearsign）
gpg --verify /tmp/site2/eworkos/dists/stable/InRelease
# Release.gpg 分离签名
gpg --verify /tmp/site2/eworkos/dists/stable/Release.gpg \
            /tmp/site2/eworkos/dists/stable/Release
# 用导出的公钥做（更贴近客户端）：
gpg --no-default-keyring --keyring ./repo.pub --verify …/InRelease
```

期望：`Good signature`，且 `Release` 里 `SHA256:` 各文件的 sha256 与磁盘一致（`sha256sum -c` 可自动核）。

### 5.5 目录页可用性

- 浏览器打开 `$B/eworkos/`，应能点击进入 `dists/`→`stable/`→`main/`→`binary-x86_64/`，并下载 `Packages`、`*.eop`。
- 禁用 JavaScript 后页面仍完整可读（自包含 HTML，无外部依赖）。

---

## 6. 需要用户操作 / 未完成的项

1. **开通 R2**（Dashboard），创建 bucket（建议 `eop-repo`），生成 S3 API 令牌（Access Key / Secret）。
2. **绑定路由/域名**：方案 A 需在 Dashboard 建 Worker 并绑定 R2 bucket、添加路由 `eop.fanqie.mom/eworkos/*`、`…/eworkos-ports/*`；方案 B 需 R2 自定义域绑定。
3. **执行发布**：`repo/publish-r2.sh`（未执行；需凭据 env）。
4. **客户端切换**：设备端 sources 改装（§1.2）。
5. Pages 根落地页**保持不变**；若采用纯 R2 托管根（方案 B 变体），需另行迁移 Pages 资产。

---

## 7. 交付物索引

- 构建：`repo/make-repo.py` 新增 `--split-arch` / `--layout=split|flat`、`--incremental`、目录页生成、`ALLOWED_ROOT` 扩展。
- 目录页：`repo/landing.py` 新增 `render_dirlisting()`。
- 发布：`repo/publish-r2.sh`（`--dry-run`，env 传凭据，不硬编码）。
- 本文：`repo/doc/SITE_STRUCTURE_V2.md`。
