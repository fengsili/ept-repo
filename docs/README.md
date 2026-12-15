# ept 源站 · 文档索引

源站 = EwokOS 的软件仓库站点，对外域名 **https://eop.eworkos.cc**。

> **先看 [DECISIONS.md](DECISIONS.md)** —— 一册看完：决策台账 + 完整设计 + 待定项。其余为分册细节。

| 文档 | 内容 |
|---|---|
| **[SOURCE_SITE_ARCHITECTURE.md](SOURCE_SITE_ARCHITECTURE.md)** | ★ 当前部署架构：R2 存储 + Pages 界面 + Worker 路由；分层职责、线上实况、构建/发布流程、验证清单、运维安全 |
| [STATIC_VS_R2_VS_WORKER.md](STATIC_VS_R2_VS_WORKER.md) | "是不是纯静态/为什么用 Worker/纯静态能否直接读 R2"：三种托管形态（Pages静态 / R2绑域直出 / Worker反代）的原理与取舍 |
| [SOURCE_SITE_PROJECT_DESIGN.md](SOURCE_SITE_PROJECT_DESIGN.md) | （旧）生成器重构设计：两个 py 脚本 → 规范 Node.js npm 项目（被下方 Vue 方案取代） |
| **[VUE_NODE_REWRITE_DESIGN.md](VUE_NODE_REWRITE_DESIGN.md)** | ★ 最终方案：Vue 3 + SSG(Nuxt) + 生成器全 Node；core(Node 引擎) + site(Nuxt 渲染层) 双层结构、构建流水线、动态目录页预渲染、deb822/JSON 双写兼容 ept、部署映射、验收与迁移 |
| [../DEPLOY.md](../DEPLOY.md) | 部署手册（Pages 过渡部署、自检命令） |
| ../doc/SITE_STRUCTURE_V2.md | 源树 split 布局（`/eworkos` `/eworkos-ports`）与目录页生成、R2 增量发布细节 |
| ../doc/EPT_SOURCES_DESIGN.md | deb822 源格式与客户端配置 |
| ../doc/REPO_LAYOUT.md | apt 仓库目录布局参考 |
| ../doc/MULTIVERSION_LUA.md | 多版本 lua 打包说明 |
| ../doc/SITE_VS_ALIYUN.md | 与阿里云镜像站的结构对比 |

## 一句话速查

- **存储（软件+元数据）**：R2 桶 `eop-repo`，前缀 `eworkos/`(x86_64)、`eworkos-ports/`(aarch64)。
- **界面（落地页）**：Cloudflare Pages 项目 `eop`（自定义域 `eop.eworkos.cc`）。
- **路由**：Worker `eop-r2-router` 把 `/eworkos*`、`/eworkos-ports/*` 反代到 R2。
- **构建**：`make-repo.py <src> <out> --split-arch` → `/tmp/site2/`。
- **发布**：界面 `wrangler pages deploy`；软件 `aws s3 sync --delete` 到 R2 两前缀。
- **凭据**：`/root/keys/{r2_key.txt,cf_key.txt}`（不入库、不打印）。
