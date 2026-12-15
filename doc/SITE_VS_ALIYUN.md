# 我们的源站 vs 阿里云 Ubuntu 镜像站：对比与优化清单

> 记录时间：2026-12-11。方法：直接探测 `https://mirrors.aliyun.com/ubuntu/` 与 `https://eop.fanqie.mom/` 的关键路径（curl），对照结构、字段、行为。
> 状态：**分析结论，待实施**。

## 1. 结构对照

| 项 | 阿里云 noble | 我们的 stable | 结论 |
|---|---|---|---|
| `dists/<suite>/Release` | 255,000B | 1,662B（线上旧）/ 新生成 1,714B | 一致（大小因包量差异） |
| `InRelease`（clearsign） | ✅ `Hash: SHA512` | ✅（新生成） | 一致 |
| `Release.gpg`（detached） | ✅ 833B | ✅ 488B | 一致 |
| `Architectures` | `amd64 arm64 armhf i386 ppc64el riscv64 s390x` | `x86_64 aarch64` | 按需，一致概念 |
| `Components` | `main restricted universe multiverse` | `main contrib` | 一致概念 |
| `Acquire-By-Hash` | ✅ yes | ✅ yes | 一致 |
| `Valid-Until` | ❌ **noble 未设** | ✅ 新生成有（Date+7d） | **我们更规范** |
| `Contents-<arch>(.gz)` | 套件根，51MB 全量合并 | 套件根，5.5KB | 位置一致（Ubuntu 风格） |
| `i18n/Translation-<lang>` | **404（阿里云无 per-component i18n）** | 套件根有 | **我们更全** |
| `by-hash/SHA256/<hash>` | 存在（需具体 hash 名探测） | 新生成完整 | 一致 |
| `pool/<comp>/<letter>/<name>/` | `pool/main/l/lua5.4/` | `pool/main/l/lua/` | 一致 |
| 同目录多版本并存 | ✅（5.4.6/5.4.7 同目录） | ✅（lua×3、python3×3） | 一致 |
| 站点根 | **HTML 前端页面**（不是目录列表） | `index.html` 落地页 | 一致（都隐藏目录列表） |
| 根目录遗留文件 | 无 | `repo.json` / `repo.json.sig` / `hello-1.0.0.eop` | **该清** |
| 缺失路径返回 | **真 404**（状态 404） | **200 + 1561B HTML 幽灵** | **该修** |

## 2. 需要优化的项（按优先级）

### P1 — 清理根目录遗留（对齐阿里云的干净根）
线上根目前有旧平铺时代的残留：
- `/repo.json`（582B，旧平铺索引，指向已不存在的 `lua-5.4.7.eop`）
- `/repo.json.sig`（**实为 404 的 HTML 幽灵**，1561B）
- `/hello-1.0.0.eop`（旧平铺产物）
- `/lua-5.4.7.eop` 引用（文件不存在）

处理（按 `REPO_LAYOUT.md` §5 迁移计划，**先盘点旧设备**）：
1. 确认没有仍走 legacy `repo.json` 的设备（`ept` 无 `dists/` 时才会回落）。
2. 删除以上文件，只保留 `/index.html`、`/repo.pub`、`/repo.pub.fpr`、`/dists/`、`/pool/`。

### P2 — 修复 Cloudflare 200-HTML 幽灵（对齐阿里云的诚 404）
现状：任何不存在的路径都返回 **200 + 1561B 落地页 HTML**。后果：
- 检测工具/浏览器以为"文件都在"；
- 真正的索引缺失时会静默看起来"存在"，直到哈希校验失败。
- （客户端已防御：`ept` 会拒绝以 `<` 开头的响应、按 sha256 校验，所以功能不受影响，但运维/用户被误导。）

修法：Cloudflare Pages 配置 `404.html` + `_redirects`（或关闭 SPA 式兜底），使未知路径返回真 404。阿里云就是真 404。

### P3 — 重新生成并部署完整源站
线上数据是 2026-12-10 的旧内容：
- `main` 只有 `lua 5.4.7`（应有 5.4.7/5.3.6/5.1.5 + python3 3.12.8/3.11.11/3.10.16）
- `contrib` 只有 `hello 1.0.0`（应有 `cc`）
- `Release` 无 `Valid-Until`

已生成的 `/mnt/data/site-out`（31MB，67 文件）已包含全部 8 包、双架构、Valid-Until、签名、由-hash、指纹文件。**只差部署**（需凭据）。

### P4 — 可选：`Contents`/`i18n` 已是 Ubuntu 风格
- `Contents-<arch>` 放套件根（与 Ubuntu 一致，非 Debian 的 per-component）。
- `i18n/Translation-<lang>` 放套件根（阿里云此路径 404，我们更全）。
- 两者都是**有意的分歧**（`ept` 客户端按套件根读取），文档化即可，不改。

## 3. 保持一致、无需改的项
- `dists/<suite>/<comp>/binary-<arch>/Packages(.gz)` 层级
- `by-hash/SHA256/<hash>` 原子镜像机制
- `pool/<comp>/<letter>/<name>/` 分层
- `InRelease` + `Release.gpg` 双签名
- 同目录多版本并存 + newest-first 索引排序

## 4. 结论
**结构层面我们与阿里云高度一致**（同为 apt 标准的 dists/pool + 签名 + by-hash）。
真正的差距只有：
1. **根目录遗留未清**（P1）
2. **Cloudflare 缺真 404**（P2）
3. **线上内容陈旧未部署**（P3）
4. 两处**我们反而更规范**：有 `Valid-Until`、i18n 比阿里云全。

以上 P1–P3 属「发布/运维」问题，不是「构建」问题；构建侧已由 `make-repo.py` 正确产出（`/mnt/data/site-out` 已验证）。
