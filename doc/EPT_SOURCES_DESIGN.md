# ept 源配置：现状与对齐 apt（deb822）的设计

> 记录时间：2026-12-11。状态：**设计文档，待实施**。
> 规范来源：`deb822(5)`、`sources.list(5)`，以及本机 `/etc/apt/sources.list.d/*.sources` 的实际结构。
> **只参考 apt 当前（deb822）的源结构，不参考 one-line 旧格式，也不照抄 apt 的注释/云初始化样板。**

## 1. 现状：`repo.conf` 只有一行 URL

设备端 `/etc/epkg/repo.conf`：

```
https://eop.fanqie.mom
```

客户端（`ept_main.c`）：
- `repo_base()`（~L239）读该文件，去尾部空白，作为唯一 base URL。
- 其余配置位（全部**全局、单值**）：
  | 文件 | 作用 | 代码位置 |
  |---|---|---|
  | `repo.conf` | base URL，一行 | `repo_base()` |
  | `channel` | 频道名，默认 `stable` | `channel_name()` |
  | `repo.pub` | 信任锚公钥（全局一个） | `PKG_PUBKEY` L48 |
  | `repo.fpr` | 密钥指纹固定（批次A新增） | `epkg_trust` |
  | `preferences` | pin 优先级 | `PKG_PREFS` L1883 |
  | `hold` | 被 hold 的包名 | `PKG_HOLD` L1459 |
- 架构来自编译期 `EPT_ARCH`，**不可配置**。
- 组件来自服务器 Release 的 `Components:`，**客户端不可选**。
- 索引全部**合并成单份** `/etc/epkg/index`。

## 2. apt 当前的源结构（以此为准）

### 2.1 目录布局
```
/etc/apt/sources.list.d/
├── ubuntu.sources          ← deb822，多个 stanza
└── docker.list             ← 旧 one-line（我们不参考）
```
我们对应目录：`/etc/epkg/sources.d/`，文件后缀统一 `.sources`（deb822）。

### 2.2 deb822 stanza（规范样例，取自本机 `ubuntu.sources` 的字段，去掉注释样板）
```
Types: deb
URIs: https://mirrors.aliyun.com/ubuntu
Suites: noble noble-updates noble-backports
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: https://mirrors.aliyun.com/ubuntu
Suites: noble-security
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
```

### 2.3 字段语义（`sources.list(5)` / `deb822(5)`）
| 字段 | 多值 | 含义 | ept 对应 |
|---|---|---|---|
| `Types` | 空格分隔 | `deb` / `deb-src` | 我们只支持 `deb`（未来 `deb-src` 对应 `ept source`） |
| `URIs` | 空格分隔 | 仓库 base URL（可多个，逐个尝试） | 现有 `repo.conf` 的 URL |
| `Suites` | 空格分隔 | 套件/channel（可多个） | 现有 `channel` |
| `Components` | 空格分隔 | 组件（可空=全部） | 现在由服务器 Release 决定 |
| `Signed-By` | 单值 | 该源信任的公钥（路径或内联） | 现有 `repo.pub` / `repo.fpr` |
| `Architectures` | 空格分隔 | 限定架构（可空=本机） | 现在编译期 `EPT_ARCH` |
| `Enabled` | 单值 | `yes`/`no` | 新增（可禁用某源而不删文件） |

### 2.4 deb822 格式规则（`deb822(5)` 实测）
- 文件 = **一个或多个 stanza**，**空行分隔**。
- 每个 stanza = 若干 `Field: value` 行；字段名后跟冒号，值两侧空白忽略。
- **字段顺序有意义**；多值用空格分隔。
- 字段名不能以 `#` 或 `-` 开头（`#` 起头是注释）。
- 续行：以空白开头的行是上一字段的续行（我们暂不支持续行，单行即可）。

### 2.5 展开与落盘（apt 行为，我们照做）
每个 `源 × Suite × Component × Arch` 展开成一条索引 URL：
```
<uri>/dists/<suite>/<component>/binary-<arch>/Packages
```
落盘按 `host_suite_component_arch` 分文件，**多源互不覆盖**。

## 3. 差距对照

| 能力 | apt（deb822） | ept 现状 |
|---|---|---|
| 源数量 | 多文件、每文件多 stanza | 1 个 |
| 每源 URIs | 多个 | 1 个 |
| 每源 Suites | 多个 | 全局 1 个 channel |
| 每源 Components | 多个/可空 | 服务器说了算 |
| 每源 Architectures | 可选 | 编译期死值 |
| 每源 Signed-By | 各源独立 | 全局一个 |
| 每源 Enabled | 支持 | 无 |
| 索引落盘 | 按源×套件×组件×架构分文件 | 合并单份 |

## 4. 设计方案：直接采用 deb822

### 4.1 目录与文件
```
/etc/epkg/sources.d/<name>.sources
```
- 每个 `.sources` 文件可含**一个或多个 stanza**，空行分隔。
- 若 `/etc/epkg/sources.d/` **不存在或为空** → 回落到旧的 `/etc/epkg/repo.conf` 单 URL（仅作为迁移期兼容，见 4.4）。

### 4.2 我们实现的字段子集
```
Types: deb
URIs: https://eop.fanqie.mom
Suites: stable
Components: main contrib
Signed-By: /etc/epkg/repo.pub
Architectures: x86_64 aarch64
Enabled: yes
```
- 未写的字段取默认：`Types: deb`、`Components:` 空=全部、`Architectures:` 空=本机 `EPT_ARCH`、`Enabled: yes`、`Signed-By:` 空=默认 `/etc/epkg/repo.pub`。
- `Suites`/`URIs` 多值时：`cmd_update` 对每个组合逐一取索引；一个组合失败不影响其他（最终汇总非零）。

### 4.3 代码改动（集中在 `ept_main.c`）
1. 解析器：`src_parse()` — 读 `sources.d/*.sources`，按空行切 stanza，逐行 `Key: value`，多值按空格拆。返回源列表。
2. `repo_base()` → 由解析器取代；保留旧 `repo.conf` 读取作为 fallback。
3. `cmd_update()`：外层遍历 `源 × Suite`，内层 `源 × Suite × Component`（组件来自该源的 `Components`，空则用服务器 Release 的 `Components:`）。
4. 索引缓存：从单份 `PKG_INDEX` 改为按 `<host>_<suite>_<comp>_<arch>` 分文件（对应 apt 的 `lists/` 命名），合并查询时遍历。
5. `Signed-By` 逐源：验签时用该源指定的 key 文件；与现有 `epkg_trust` 指纹固定叠加。
6. `channel_name()` 由 per-source `Suites` 取代；旧 `--channel` 仅作用于旧 `repo.conf` 路径。

### 4.4 迁移兼容
- `sources.d/` 非空 → 用新逻辑；否则回落旧 `repo.conf`。
- 提供一次性迁移：若只有 `repo.conf`，`ept update` 提示「建议迁移到 sources.d」，并给出等价的 `.sources` 内容（不自动改，避免破坏）。
- 旧 `repo.conf` 长期保留为 fallback，不强制删除。

## 5. 必须保持不变（客户端 ept 依赖，不得改）
- `<base>/dists/<ch>/InRelease`（优先）、`Release`+`Release.gpg`
- `<base>/dists/<ch>/<comp>/binary-<arch>/Packages(.gz)`
- `<base>/dists/<ch>/<comp>/source/Sources(.gz)`
- `<base>/dists/<ch>/Contents-<arch>`（套件根）
- `<base>/dists/<ch>/i18n/Translation-<lang>`（套件根）
- `<base>/repo.pub`

## 6. 验证方法
- 构造两个源文件：一个指向主仓（`Suites: stable`），一个指向测试仓（`Suites: testing`）。
- `ept update` 应分别拉取两套索引，落盘文件按源区分。
- `ept install` 能从两个源的合并视图选包；同名包按（源优先级 / pin）决定。
- 故意让一个源不可达：另一个仍成功，最终退出码非零并指明哪个源失败。
- `Enabled: no` 的源应被完全跳过。
- 旧 `repo.conf`（无 `sources.d`）行为与现在完全一致。

## 7. 优先级
1. **解析器 + 单源 deb822**（`sources.d/` 一个文件一个 stanza）：这是核心，做完就"结构对齐 apt"。
2. **多 stanza / 多源 / 多 Suite**：在 1 的基础上扩循环。
3. `Enabled`、per-source `Signed-By`、`Architectures` 过滤：随 2 一起。
4. 索引分文件落盘：与 2 同时做（否则多源会互相覆盖）。

> 不做：one-line `.list` 格式、deb822 续行、apt 的 `[arch=]` 方括号限制项、云初始化注释样板。

## 8. 实现记录（2026-12-11）

状态：**已实施**，代码在 `projects/epkg/ept_main.c`（+893 / -32 行）与 `projects/epkg/doc/ept.1`（+50 / -5 行）；`make ARCH=x86 HW=x86 all`
与 `make ARCH=aarch64 HW=virt all` 均 0 warning 通过（两个工具链在 /root/ewo-run 下）。未改动 `pkg_core.c`、未新增公共 API。

### 8.1 实际改动（函数 / 行号，行号对应实施后文件）

| 位置 | 改动 |
|---|---|
| `verify_inrelease_with()` L140 | 新增：用指定 keyring 验 clearsigned InRelease；`verify_repo_sig_with()` 同理验 detached（`verify_repo_sig` 保留为默认 key 包装）。 |
| `src_t` + `src_parse()` L297-511 | deb822 解析器：读 `<PKG_ETC>/sources.d/*.sources`，空行切 stanza，`Field: value`，多值空格拆分；支持 `Types/URIs/Suites/Components/Signed-By/Architectures/Enabled`；缺省值按 §4.2。 |
| `merge_doc_filter()` L741 | 原 `merge_doc()` 增加 `newest` 模式（同名取较新版本）与可选本机架构过滤；legacy 路径仍 first-wins、不过滤，行为不变。 |
| `index_cache_path_src()` L868 | 分源缓存命名：空前缀 = 旧的 `<channel>-<rel>`；非空 = `<host>_<suite>-<rel>`，其中 `rel` 以 `<comp>/binary-<arch>/` 开头，落盘即 `<host>_<suite>_<comp>_<arch>`。 |
| `cache_prefix()` L1028 | 由 URI+suite 生成可安全落盘的 `<host>_<suite>` 前缀。 |
| `fetch_release_verified()` L1051 | 单 (URI,suite) 的 Release 验签：InRelease 优先，回落 Release+Release.gpg/.sig；用该源 `Signed-By` key；含 Valid-Until 新鲜度检查。 |
| `src_key_ready()` L1116 | per-source key：`Signed-By` 只读本地（不联网、不参与 `repo.fpr` pin）；无 `Signed-By` 时第一个源走旧 `key_sync()`，其余源共用本地 key。 |
| `update_one_source()` L1169 | 源 × URI × Suite × Component × Arch 循环；单个索引失败只记该源失败，不中止；Contents-<local-arch> 与 i18n 合并；Sources 条目写入 `source_uri`。 |
| `commit_update_ctx()` L1345 | 把合并后的 packages/sources/contents/Translation 写回 `PKG_INDEX`、`<PKG_ETC>/sources`、`PKG_CONTENTS`、`<PKG_ETC>/i18n/*`，读者路径不变。 |
| `cmd_update_sources()` L1408 | 多源调度：逐源执行，汇总；任一启用源失败 → 退出码 1。 |
| `cmd_update()` L1466 | 新分发：`sources.d` 有启用 stanza 走新路径；否则回落 `cmd_update_legacy_path()`（并打印迁移提示）。 |
| `cmd_update_legacy_path()` L1529 | 原 `cmd_update` 主体原样保留（`repo.conf` + `--channel`），行为/输出/落盘与旧版逐字节一致（已用改前代码对照验证）。 |
| `cmd_file()` L2157 | 读合并的 `PKG_CONTENTS`；没有合并文件时回退扫 `index/` 下分源 Contents。 |
| `cmd_source()` L2406 | 改用 Sources 条目的 `source_uri` 下载（多源时不串源）；旧条目无此字段才回落 `repo.conf`。 |
| `cmd_clean()` L2593 | 已按目录整删 `index/`，覆盖新旧两种命名；补注释说明。 |
| `merge_doc_filter()` 调用点 | 多源 packages 用 `merge_doc_filter(...,1,EPT_ARCH)`（同名取较新 + 只收本机架构）；Translation 仍用 first-wins 的 `merge_doc()`。 |

### 8.2 与设计的偏差 / 取舍

1. **`Signed-By` 不叠加 `repo.fpr`**：设计 §4.3-5 说"与 `epkg_trust` 指纹固定叠加"。实际实现为：显式 `Signed-By` 是本地信任锚（apt 语义：该源只信这个 key 文件），直接读该文件验签，不走"从同主机抓 key 再比对 pin"的 `key_sync()`。原因：`key_sync()` 会从 URI 抓 `repo.pub` 并写全局 `repo.pub/repo.fpr`，多源下会互相覆盖，且与 apt 的 per-source keyring 语义相反。无 `Signed-By` 的源才沿用旧 `key_sync()`（首个源）以保证设备现有部署不变。限制：显式 `Signed-By` 路径不做 `repo.fpr` pin 校验（pin 本来就是对"联网抓 key"的防护，此处 key 是本地操作者提供的，无需该防护）。
2. **多 URI（`URIs` 多值）是"逐个尝试直到成功"**，不是"每个 URI 都拉"：同一 suite 内容通常镜像等价，全部拉取会重复合并。设计 §2.3 写"逐个尝试"，一致。
3. **`Components` 空 = 服务器 Release 的 `Components`**（§4.3-3）。`Architectures` 空 = 本机 `EPT_ARCH`；非空时全部 `binary-<arch>` 索引都拉取并分源落盘，但**只有 `architecture` 为 `all`/本机的条目进入合并安装视图**（`merge_doc_filter`）。原因：resolver 的裸名查找不做架构过滤，若把 aarch64 条目并入 x86_64 的单一视图，`ept install <name>` 可能选中并安装错误架构的 `.eop`。外架构索引仍缓存，供未来带 arch 限定的查询使用。
4. **`Types`**：缺省 deb；给定且不含 `deb`（如仅 `deb-src`）的 stanza 跳过并打印说明。`deb-src` 源索引（`<comp>/source/Sources`）仍按原行为随 deb 源一起拉取。
5. **内联 `Signed-By`（`BEGIN PGP PUBLIC KEY BLOCK`）不支持**：`pgp_verify_*` 虽能解析 armor，但需要把该 key 落盘/传内存；为最小改动，遇到内联块打印警告并回落默认 `repo.pub`。设计 §2.3 只列"路径或内联"，此处实现路径形式。
6. **合并视图仍是单文件 `PKG_INDEX`**（§4.2-4 要求），同名包取较新版本；`ept list/show/install/policy/upgrade/autoremove` 全部无需改动。
7. **Contents / i18n 合并**：Contents 按文本拼接写 `PKG_CONTENTS`；Translation 按 name first-wins 合并写 `<PKG_ETC>/i18n/Translation-<lang>`。分源原始副本保留在 `index/` 下供调试。
8. **`ept update --channel`**：新路径不适用（打印提示）；旧 `repo.conf` 路径照旧生效（已测）。
9. **迁移提示**：无 `sources.d` 时打印等价 `.sources` 内容建议，不自动写文件（§4.4）。

### 8.3 未做项

- one-line `.list` 格式、deb822 续行、`[arch=...]`/`[signed-by=...]` 方括号限制项（设计已列为不做）。
- `ept source`（deb-src）尚未做到"按 component 精确选择源"——按 name 匹配第一条 Sources 记录，`source_uri` 已保证 URI 正确。
- 多 URI 源之间未做"主/备"区分，均为顺序尝试；未实现 apt 的 mirror 轮转/评分。
- 分源 Contents 只在没有合并 `PKG_CONTENTS` 时被 `ept file` 读取；正常情况下只读合并视图。
- `SRC_MAX_LIST`/`SRC_MAX_STANZAS` 上限 8/16（每 stanza 8 个 URI/suite/component/arch 槽位）；`src_parse` 超出会打印警告并忽略多余项。`cmd_update` 把 src_t 表 **堆分配**（不放在栈上），因为 EwokOS 任务栈较小。

### 8.4 验证（宿主机，沙箱 PKG_ETC，未触碰真实 `/etc/epkg`）

用 `repo/make-repo.py` 生成两个本地签名源（`http://main.test` suites=stable，
`http://test.test` suites=testing，同一 gpg key），宿主机构建的 ept（文件系统伪 HTTP 后端）：

- 两源索引分别落盘：`index/main.test_stable-main-binary-x86_64-Packages`、
  `index/test.test_testing-main-binary-x86_64-Packages` 各自独立存在。
- 合并视图可查：`hello` 来自 main、`beta` 来自 test、同名 `lua` 取较新的 5.5.0（test），
  `url` 分别指向各自 `pool/...`；`ept file`/`search`/`show` 正常。
- 一源不可达（`http://nope.test`）：`main.test` 仍成功落盘并写入合并视图，退出码 1，
  输出指明 `test.sources FAILED`。
- `Enabled: no`：该 stanza 打印 skip，未拉取索引，退出码 0。
- 多 suite / 多 arch：`Suites: stable testing` + `Architectures: x86_64 aarch64` 展开为
  2 suite × 2 arch × 1 comp 分文件落盘；aarch64-only 包被正确排除在合并安装视图之外。
- 旧 `repo.conf` 行为不变：用改前 `ept_main.c` 与改后分别跑同一 `repo.conf` 沙箱，
  除新增迁移提示行外**输出逐行相同、产出文件 sha256 相同**；第二次 update 仍命中 cache。
- 内存：ASAN（`-fsanitize=address`, `detect_leaks=1`）跑双源 update 无错误。
