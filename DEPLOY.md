# 部署 ept 源站（eop.fanqie.mom）— 可一键部署手册

> 状态：**已准备到「可一键部署」，尚未执行部署**（部署需用户授权）。
> 面向源站运维。构建脚本：`repo/make-repo.py`（`repo/make-repo.sh` 是 wrapper）；
> 落地页/404 生成：`repo/landing.py`。
> 相关背景：`repo/doc/SITE_VS_ALIYUN.md`、`repo/doc/REPO_LAYOUT.md`。

## 0. 本手册解决了什么

| 项 | 内容 | 落实方式 |
|---|---|---|
| **P1** 根目录遗留清理 | 线上根的 `repo.json` / `repo.json.sig` / `hello-1.0.0.eop` 是旧平铺时代残留，**构建器从不生成它们**（`git log -S` 证实），只需部署干净目录即可让它们在 CDN 上消失。 | 全新目录部署 = 整站替换；`make-repo.py` 末尾的**根目录允许清单守卫**会在生成时就拦截任何多出来的条目。 |
| **P2** 真 404 | 线上任意不存在路径返回 `200 + 1561B` 落地页幽灵。 | 根目录放 `404.html`：Cloudflare Pages 对未命中路径用它作响应体**并返回真实 404**，且**自动禁用 SPA 的 `index.html` 200 兜底**。生成器已产出 `404.html`。 |
| **P3** 重生成完整站点 | 线上仍是 2026-12-10 旧内容（缺 cc、python3、Valid-Until）。 | 用当前 `repo/` 源码重新 `make-repo.py` → `/tmp/site-ready`（31MB / 68 文件 / 8 包×双架构）。 |

**根目录允许清单**（除此之外都是遗留，不该出现）：
`index.html`、`404.html`、`repo.pub`、`repo.pub.fpr`、`dists/`、`pool/`、
（可选 Pages 控制文件）`_headers`、`_redirects`。

> **关键：不要配置 `_redirects` 里的 `/* /index.html 200` 兜底规则。** 那会把真 404 又变回 200 幽灵。
> 本部署目录**不含** `_redirects` / `_headers`；若曾在别处手工加过 SPA 兜底规则，删掉它。

## 1. 构建（构建机，一条命令）

```sh
# 从仓库根 /root/ewo 执行；先确保 eop-build 已构建（见 projects/epkg/doc/DEPLOY_PAGES.md §1）
rm -rf /tmp/site-ready
REPO_BASE="https://eop.fanqie.mom" EOP_BUILD=/tmp/eop-build \
ARCHES="x86_64 aarch64" CHANNELS="stable" COMPONENTS="main contrib" \
    python3 repo/make-repo.py /root/ewo/repo /tmp/site-ready
```

产物：`/tmp/site-ready/{index.html,404.html,repo.pub,repo.pub.fpr,dists/,pool/}`。
生成器结束时若根目录出现清单外文件会**直接报错退出**（防遗留）。

## 2. 部署前自检（构建机，应全绿）

```sh
cd /tmp/site-ready
test -f 404.html && echo "404 OK"
test ! -e repo.json -a ! -e repo.json.sig -a ! -e hello-1.0.0.eop && echo "no legacy OK"
grep -E 'Valid-Until|Components: main contrib' dists/stable/InRelease
find pool -name '*.eop' | wc -l          # 期望 15（lua×3 + python3×3 + cc =7 个按架构×2 =14，hello 为 all 单包 =1，合计 15）
du -sh . ; find . -type f | wc -l         # 期望 31M / 68
```

## 3. 部署（一条命令；**需用户授权后**才执行）

> ⚠️ 本手册**只给命令形式，不含任何凭据值**。凭据只在运行时从 `cf_key.txt` 载入，绝不写入文件、绝不打印。

```sh
set -a; . /root/keys/cf_key.txt; set +a        # 导出 CLOUDFLARE_API_TOKEN 等（值不在此文件）
npx -y wrangler pages deploy /tmp/site-ready --project-name=eop --commit-dirty=true
```

- `--project-name=eop` 即线上 Pages 项目；自定义域 `eop.fanqie.mom` 已绑定到它。
- `wrangler pages deploy` **每次上传的是完整目录、生成一个全新部署**：线上旧部署的
  `repo.json` / `repo.json.sig` / `hello-1.0.0.eop` 会因新部署不含它们而**自动消失**（P1 随之完成）。
- 默认即部署到生产（production）。如需先发预览，加 `--branch=preview` 后经 dashboard 提升。
- Dashboard 备选：**Workers & Pages → eop → Create deployment → Upload assets**，拖入 `site-ready/` 内容。

## 4. 部署后验证（**在任意机器执行**；逐条对照期望）

设 `B=https://eop.fanqie.mom`。`%{http_code}` 为期望状态码。

### 4.1 P2 —— 真 404（最重要）

```sh
curl -s -o /dev/null -w '%{http_code}\n' "$B/nonexistent-xyz"     # 期望 404（不是 200！）
curl -s -o /dev/null -w '%{http_code}\n' "$B/repo.json"           # 期望 404（旧遗留真文件）
curl -s -o /dev/null -w '%{http_code}\n' "$B/repo.json.sig"       # 期望 404（旧幽灵）
curl -s -o /dev/null -w '%{http_code}\n' "$B/hello-1.0.0.eop"     # 期望 404（旧遗留）
curl -s "$B/nonexistent-xyz" | grep -q 'Page not found' && echo "404 body OK"   # 响应体是 404 页而非落地页
```

### 4.2 P3 —— 内容新鲜度

```sh
curl -s "$B/dists/stable/InRelease" | grep -E 'Valid-Until|Components: main contrib|Architectures: x86_64 aarch64'
curl -s -o /dev/null -w '%{http_code}\n' "$B/dists/stable/InRelease"                 # 200, 约 2251B
curl -s "$B/dists/stable/main/binary-x86_64/Packages"   | grep -o '"name": *"[^"]*"' | sort -u   # 应见 lua×3 + python3×3
curl -s "$B/dists/stable/contrib/binary-x86_64/Packages"| grep -o '"name": *"[^"]*"' | sort -u   # 应见 cc + hello
```

### 4.3 部署后响应对照表（期望）

| 请求路径 | 期望状态 | 期望内容 / 说明 |
|---|---|---|
| `/` | **200** | `index.html`（约 26465B，含全部 8 包） |
| `/index.html` | **200** | 同上 |
| `/404.html` | **200** | 真文件（`Page not found`），直接访问时为 200 |
| `/dists/stable/InRelease` | **200** | 约 2251B，含 `Valid-Until`、`Components: main contrib` |
| `/dists/stable/Release` | **200** | 约 1714B |
| `/dists/stable/Release.gpg` | **200** | 约 488B |
| `/dists/stable/main/binary-x86_64/Packages` | **200** | 6 包（lua×3、python3×3） |
| `/dists/stable/main/binary-aarch64/Packages` | **200** | 6 包 |
| `/dists/stable/contrib/binary-x86_64/Packages` | **200** | 2 包（cc、hello） |
| `/dists/stable/contrib/binary-aarch64/Packages` | **200** | 2 包 |
| `/pool/main/l/lua/lua_5.4.7_x86_64.eop` | **200** | `application/octet-stream`，非 HTML |
| `/pool/contrib/c/cc/cc_0.9.27+git20200814.62c30a4a+ewok2_x86_64.eop` | **200** | `application/octet-stream` |
| `/repo.pub` | **200** | OpenPGP keyring（约 663B） |
| `/repo.pub.fpr` | **200** | `DD8E13A414235D8EDBCA82FE5744F188D0307DA5` |
| `/repo.json` | **404** | 遗留已清除 |
| `/repo.json.sig` | **404** | 幽灵已消除 |
| `/hello-1.0.0.eop` | **404** | 遗留已清除 |
| `/nonexistent-xyz` | **404** | 通用未命中路径，真 404 |
| `/_redirects` | **404** 或不存在 | 本部署无此文件；**绝不**应存在 `/* /index.html 200` 规则 |

> 判定 P2 成功的最低标准：`curl -s -o /dev/null -w '%{http_code}' https://eop.fanqie.mom/nonexistent-xyz` 输出 **404**。

## 5. 需要用户了解 / 决定的点

1. **部署需授权**：本手册不执行部署；`wrangler pages deploy` 与读取 `/root/keys/cf_key.txt` 均需用户明确授权。
2. **Pages 无 dashboard「SPA 模式」开关**：Cloudflare Pages 的 SPA 兜底是「找不到静态资源且根目录无 `404.html` 时回落 `index.html`」的默认行为，并非一个可勾选的模式。**根目录放 `404.html` 即修复，无需改 dashboard。**（`not_found_handling` 是 Workers Static Assets 的选项，不是 Pages 的，不要混用。）
3. **不要手工加 SPA 兜底**：任何 `_redirects` 的 `/* /index.html 200` 都会让真 404 失效。
4. **旧设备盘点（REPO_LAYOUT §5 步骤 0）**：删除 legacy `repo.json` 前，理想情况应确认无仍走 `repo.json` 回落的旧 `ept`（`ept` 仅在无 `dists/` 时才回落 legacy）。当前部署已带 `dists/`，现代 `ept` 不受影响；若仍担心极老设备，可保留一个周期再清——但**线上文件已陈旧且指向不存在包**，实际不可用，建议直接清。
5. **CDN 缓存**：Cloudflare 可能缓存旧响应若干分钟；验证若见旧值，等 1–2 分钟或带 `?v=$(date +%s)` 重试。

## 6. 硬边界（执行者须知）

- **不要**在没有用户授权时部署。
- **不要**读取或打印 `/root/keys/*` 的任何值；只允许 `set -a; . /root/keys/cf_key.txt` 这种命令形式。
- **不要**上传 `repo/signing/repo.key`（私钥）——它不在 `site-ready/` 里。
- 部署目录必须整目录替换（`wrangler pages deploy` 天然如此），不要只增量上传个别文件。
