# 多版本 lua 包：构建与交付状态

> 状态：**已构建并验证结构，尚未部署上线，未做设备运行时冒烟。**
> 最后核实：2026-12-11，对象为 `/tmp/eop-repo-lua-ver` 等 scratch 产物与本仓库 `pkgs/`。

本文记录为 `ept` 仓库增加「同一包名的多个版本」（Debian 风格：同 `Package:`、不同 `Version:`）时做了什么、验证到哪一步、还差什么。

---

## 1. 产出

三个版本，全部 `name: "lua"`，每版本 x86_64 与 aarch64 各一份，共 **6 个 `.eop`**：

| 版本 | 源 | x86_64 `bin/lua` | aarch64 `bin/lua` | 源码目录（仓库内） |
|------|----|------------------|--------------------|---------------------|
| 5.4.7 | 既有 `/root/ewo/projects/lua/src`（重建，与旧 payload 逐字节一致） | 436240 B | 381760 B | `pkgs/lua` |
| 5.3.6 | 官方 `lua-5.3.6.tar.gz`，sha256 `fc5fd69b…466d60` | 395200 B | 349544 B | `pkgs/lua-5.3.6` |
| 5.1.5 | 官方 `lua-5.1.5.tar.gz`，sha256 `2640fc56…695333` | 359328 B | 318912 B | `pkgs/lua-5.1.5` |

- 源码 tarball 与构建脚本：`/root/ewo-lua-ver-sources/`、`/root/ewo-lua-ver-build/build_lua.sh`
- 构建：`x86_64-elf-gcc` 13.2.0 / `aarch64-none-elf-gcc` 13.3.1，`-Ttext=100`，静态链接 `--start-group -lewoksys -lc -lgloss -lm`，flags 对齐 `projects/lua/Makefile`（`-DLUA_USE_POSIX -include luaeconf.h`）
- 交付设计：目录用 `pkgs/lua`、`pkgs/lua-5.3.6`、`pkgs/lua-5.1.5`（各自独立，避免陈旧索引交叉），但三个 manifest 的 `name` 都是 `"lua"` → 生成三条同 `Package:` 不同 `Version:` 的 stanza。

## 2. make-repo.py 的改动（多版本支持）

三处最小改动（详见 `make-repo.py`）：

1. **允许同 name 多版本**：只拒绝完全相同的 `(name, version)` 重复（`seen_nv`）。
2. **每个 `Packages` 列表按版本新→旧排序**（`_entry_order` / `_verrevcmp`，Python 移植自 `pkg_core.c` 的 `pkg_ver_cmp`）——让 `ept` 这种「取第一条匹配」的消费者默认解析到最新版。
3. `Contents-<arch>` 与 i18n 按 **name 去重**（多版本映射同一路径/描述）。

## 3. 验证到什么程度

**已做（结构与静态）：**
- scratch 仓库 `/tmp/eop-repo-lua-ver` 已生成、已签名（`InRelease`/`Release.gpg` 均在）
- 6 个 `.eop` 逐个解包核对：`data.tar.gz` 非空，含 `bin/lua` + `usr/share/lua/hello.lua`
- `bin/lua` 的 **ELF 架构正确**：x86_64 包内是 ELF x86_64、aarch64 包内是 ELF aarch64
- 每个包内嵌 manifest 的 `architecture` 是**具体架构**（非 `any`），`version` 正确
- `Packages` 6 条 stanza：`size`/`sha256` 各异且与磁盘 `.eop` 一致、新→旧排序正确

**未做：**
- **设备运行时冒烟**：EwokOS 是裸机镜像，qemu-user 跑不了，需要完整 `porting.qemu` 镜像 + 自定义 rootfs。目前只有静态验证（5.4.7 重建版与已知良好的旧 payload 逐字节一致，是间接佐证）。
- **未部署**：live 站 `https://eop.fanqie.mom/` 的 `dists/stable/main/binary-x86_64/Packages` 仍只有 `lua 5.4.7` 一条。

## 4. 阻塞项：F23 / F24（必须修才能用 `=版本` 安装）

多版本索引已就绪，但 `ept` 侧有两个未闭合逻辑（详见 `projects/epkg/OPTIMIZATION_PLAN.md` §9.11 第五轮）：

- **F23**：`ept install lua=5.3.6` 跑不通——`cmd_install`/`install_one` 从不解析 `name=version`，整串当包名 → `index_find` 找不到。`install`/`download`/`reinstall` 都不支持 `=ver`（只有 `show` 支持）。
- **F24**：`ept show lua=5.3.6` 误报——`cmd_show` 先取第一条（现=最新 5.4.7）再比对 `want_ver`，多版本新→旧排序后必然不等 → 报 "is at version 5.4.7 (not 5.3.6)"。

**正解**：`index_find` 扩展为 `index_find(name, want_ver)`，`want_ver==NULL` 取最新、非空则精确匹配并列出可选版本；`install_one` 透传 `want_ver`（依赖递归传 NULL）；`cmd_install`/`cmd_download`/`reinstall`/`cmd_show` 统一用 `name=ver` 解析。约 20–30 行，不改索引格式。

## 5. 上线路径（修完 F23/F24 之后）

1. 修 F23/F24，重建 `ept`
2. `make-repo.py` 全量重生成（`ARCHES="x86_64 aarch64" COMPONENTS="main contrib"`）
3. 部署 `dists/` + `pool/` 到 Cloudflare Pages（注意：`docs/REPO_LAYOUT.md` §5 迁移计划 + `DEPLOY_PAGES.md`）
4. 设备上 `ept update && ept install lua=5.3.6` 运行时验证
