# 纯静态 / R2 直出 / Worker 路由 —— 三种部署形态与取舍

> 本文只回答一个问题：**"源站是不是纯静态？为什么有个 Worker？纯静态到底能不能直接读 R2 桶？"**
> 基于 2026-12-15 线上真实配置（域名 `eop.eworkos.cc`）。不含凭据值。

---

## 0. 先把概念掰清楚（这是最容易混的地方）

有两件不同的事，别搅在一起：

1. **内容是不是静态**：站点里的东西（`.eop` 包、`dists/` 元数据、`index.html`）是不是**预先生成好的文件**，请求时不需要"计算/生成/查库"。
2. **由谁、怎么把这些文件发出去**：托管平台在**服务端**如何把"URL 路径"映射到"一份字节"。

"纯静态" 只保证第 1 点。第 2 点取决于你选哪种托管方式——而不同托管方式**能不能访问 R2 桶，差别很大**。

---

## 1. 三种把内容发出去的方式

### 方式 A：Pages 纯静态托管（只看自己的部署目录）

- 原理：部署时把一堆文件上传，之后服务器**纯粹按路径找同名文件返回**（`/a/b` → 返回目录里的 `b`）。
- 没有代码执行环境：**它绝不会去别的存储（如 R2）里取对象**，它只认自己那次部署的目录。
- 结论：**Pages 这类纯静态托管 = 读不了 R2**。（不是"禁止读"，而是它根本没有代码去读，只会返本地文件。）

### 方式 B：R2 桶直接绑自定义域（对象存储本身就是静态托管）

- 原理：Cloudflare R2 本身就是"对象存储 + HTTP 静态托管"。把一个自定义域（如 `repo.eworkos.cc`）**直接绑到桶**，那么"对象的 key"直接就是 URL 路径。
  - 桶里有 `eworkos/dists/stable/Release` → `https://repo.eworkos.cc/eworkos/dists/stable/Release`
  - 桶里有 `eworkos/index.html` → `https://repo.eworkos.cc/eworkos/`（R2 对目录请求返回 index.html 需看配置/或 key 是否精确命中）
- **零代码、零 Worker**。这就是"纯静态直接出 R2 内容"的标准做法。
- 代价：URL 就是 **桶的 key 原样**。如果桶结构里带前缀 `eworkos/`，URL 里也必然带 `eworkos/`——要么接受前缀重复（`repo.eworkos.cc/eworkos/...`），要么把桶结构改成"桶根即源根"并**每个源一个桶/子域**。

### 方式 C：Worker 路由反代到 R2（当前线上用的）

- 原理：在域名前挂一条轻量 Worker 路由，比如 `eop.eworkos.cc/eworkos/* → Worker → env.BUCKET.get(key)`。Worker 读 R2 对象、加缓存头、目录请求映射 `index.html`，再返回字节。
- **有代码，但极轻、无状态**：约 40 行，没有数据库、不渲染、不计算，纯粹"把路径翻译成 R2 的 key 再取回来"。它不是业务后端，是**边缘路由器/反代**。
- 好处：**同域名 + 干净 URI**（`eop.eworkos.cc/eworkos/...`），且能顺带做缓存头、目录→index.html 映射。
- 代价：站点不再是"零代码托管"，多一个 Worker（免费额度内几乎零成本）。

---

## 2. 一句话回答你的疑问

| 你的问题 | 准确回答 |
|---|---|
| 现在还用 Worker 了？ | 是，`/eworkos*`、`/eworkos-ports/*` 走 Worker `eop-r2-router`。 |
| 那是不是就不是纯静态了？ | **内容 100% 是静态**（都是预生成文件，无请求期计算）；**服务侧不是零代码**（那段用无状态 Worker 从 R2 取文件）。准确说：**"静态内容 + 一个边缘路由器"**。 |
| 纯静态读不了 R2 桶？ | **Pages 这种纯静态托管读不了**（它没有代码去读，只返自己部署目录里的文件）。**但 R2 自己就能当静态源直出**（方式 B，绑自定义域，零代码）——所以"纯静态读不了 R2"不是绝对命题，取决于用哪种托管。 |
| 想完全不要 Worker 行不行？ | 行。选方式 A（全塞 Pages，丢 R2 增量）或方式 B（R2 绑自定义域直出，URL 形式变）。 |

---

## 3. 三种方式对比

| 维度 | A：全塞 Pages | B：R2 直接绑域 | C：Worker 反代 R2（现状） |
|---|---|---|---|
| 服务侧代码 | 零代码 | 零代码 | 约 40 行无状态 Worker |
| 能不能出 R2 内容 | ❌ 不能（只看自己目录） | ✅ 能（R2 本身托管） | ✅ 能（Worker 取 R2） |
| URL 形式 | 自定义目录，可任意 | **桶 key 原样**（前缀会暴露） | 同域名 + 干净路径（`/eworkos/...`） |
| 增量发布 | ❌ 每次整目录新部署 | ✅ R2 sync 增量 | ✅ R2 sync 增量 |
| 首页可版本化回滚 | ✅ Pages 部署历史 | ❌ | ✅ Pages + R2 各自 |
| 缓存粒度 | 统一 | 对象级（需配 Cache Rule） | Worker 可按路径设 max-age |
| 目录→index.html | 平台自动 | 需 key 精确命中或配规则 | Worker 显式映射 |
| 复杂度 | 低 | 低 | 中（多一条 Worker） |
| 适合 | 小站、图省事 | 只要 R2、能忍 URL | **同域名 + 干净 URI + 增量（本需求）** |

---

## 4. 当前线上到底怎么配的（实测）

```
eop.eworkos.cc                      CNAME → eop-6pw.pages.dev   （Pages 项目 eop：落地页/404/repo.pub）
eop.eworkos.cc/eworkos,     /eworkos/*      → Worker eop-r2-router → R2 桶 eop-repo 前缀 eworkos/
eop.eworkos.cc/eworkos-ports, /eworkos-ports/* → Worker eop-r2-router → R2 桶 eop-repo 前缀 eworkos-ports/
```

Worker `eop-r2-router` 逻辑（约 40 行，无状态）：
- `/eworkos`、`/eworkos-ports`（无尾斜杠）→ 301 到带斜杠；
- `BUCKET.get(key)`；未命中且非目录 → 尝试 `key + "/index.html"`；目录 → `key + "index.html"`；
- 缓存头：`dists/`、`pool/` 产物 `max-age=3600`，其它 `max-age=300`；
- 未命中 → 404。

实测：`/`=200、`/eworkos/`=200、`/eworkos/dists/stable/Release`=200、`/eworkos/pool/.../lua_5.4.7_x86_64.eop`=200(application/x-tar)、`/eworkos`=301、`/nonexistent-xyz`=404。

---

## 5. 如果要改造，怎么选

- **保留现状（方式 C）**：同域名、干净 URI、增量、界面可回滚。唯一"代价"是多一个无状态 Worker。**推荐**（对"源站"这种场景最合适）。
- **去掉 Worker、要零代码（方式 B）**：给 R2 绑自定义域（如 `repo.eworkos.cc`），删掉 Worker 路由。功能等价，但：
  - URL 变成 `repo.eworkos.cc/eworkos/...`（前缀重复）→ 或改成两桶 `repo.eworkos.cc`/`repo-ports.eworkos.cc` 让桶根=源根；
  - 客户端源地址要跟着改；
  - 落地页（首页）如果也想从 R2 出，需一起放进桶；否则首页仍留 Pages（那就仍是"Pages+R2 两处"，但没有 Worker）。
- **彻底零对象存储（方式 A）**：全部塞进 Pages 部署目录，删 R2、删 Worker。纯静态直出，但丢增量发布、每次整目录重传。

> 结论：**"纯静态"和"用 R2"不冲突**——R2 本身就能纯静态直出（方式 B）。我们之所以多一个 Worker，只是为了让 URL 保持 `eop.eworkos.cc/eworkos` 这个整齐形式，并不是因为"纯静态读不了 R2"。
