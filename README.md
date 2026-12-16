# MMOS CLI

`@muchenai/mmos-cli` 提供 `mmos-cli` 命令。这个仓库包含 TypeScript 客户端、命令清单、内置技能和测试。构建和离线查询只需要本仓库。登录和业务操作需要已启用 CLI 的 MMOS 服务，网页授权、权限校验和业务处理由服务端负责。

## 通过 npm 安装

使用 Node.js 22 或更新版本。在终端中安装或升级到最新版。

```sh
npm install --global @muchenai/mmos-cli
mmos-cli --version
mmos-cli profile list
```

首次使用 npm 版时，按[连接 MMOS](#连接-mmos)配置服务地址并完成网页授权。若已通过 MC Work 安装同名命令，请先核对命令来源，避免重复安装。

## MC Work 安装

维护者可在沐晨市场选择「CLI 工具 → 从 Git 导入」，填写 `https://github.com/muchenai/mmos-cli.git`、分支 `main` 和子目录 [`build/mc-work`](build/mc-work)。该目录已包含可运行的程序和指南。公开仓库不授予任何 MMOS 业务权限。

在沐晨市场上架后，搜索 `mmos-cli`，选择「安装 CLI 与指南」。客户端提供 Node 环境，在新对话里运行 `mmos-cli --version` 检查版本。如果电脑已全局安装同名命令，请先确认来源。市场不会覆盖无法确认来源的本地工具。试装请使用无同名命令的独立环境。

从 0.2.3 起，市场版在没有个人配置时默认连接正式环境 `https://mmos.muchenai.com`（`prod`）。无需填写地址，可直接说「请帮我用普通只读权限登录 MMOS」。升级会保留已选环境，详见[连接 MMOS](#连接-mmos)。

市场版保留离线帮助、版本、授权范围和 19 个技能。首次完成 MMOS 网页授权后，客户端从当前环境的 `/api/v1/assistant/commands` 获取只读 JSON，按随包命令 ID 和 SHA-256 校验后写入 `~/.mmos-cli/cache`。不同配置、服务地址和契约版本的缓存相互隔离。缓存仅含命令定义，所有可执行代码都在市场目录内。

沿用已有登录或升级后遇到 `SCHEMA_REQUIRED`，运行 `mmos-cli schema sync`。如果返回 `CONTRACT_MISMATCH`，核对服务地址和客户端版本。同步失败保留原缓存。清单就绪后，查询参数和 `--dry-run` 无需联网。发布和版本维护见[沐晨市场发布手册](market/README.md)。

## 独立安装包

使用 Node.js 22 或更新版本。开发和 CI 使用 Node.js 22.22.2 和 pnpm 10.27.0。可从源码打包安装。

```sh
git clone https://github.com/muchenai/mmos-cli.git
cd mmos-cli
pnpm install --frozen-lockfile
pnpm pack
npm install --global ./muchenai-mmos-cli-0.2.5.tgz
mmos-cli --version
```

已有安装包时只需运行最后两条命令。安装包包含命令清单和技能，无第三方运行时依赖。Windows PowerShell 限制脚本执行时可使用 `mmos-cli.cmd`。

## 离线试用

普通安装包直接运行以下命令。市场版首次使用请先完成下方的「连接 MMOS」。

```sh
mmos-cli --help
mmos-cli schema --list
mmos-cli schema project.get
mmos-cli skills list
mmos-cli skills read mmos-shared
mmos-cli project get --id 7 --dry-run
```

`--dry-run` 只在本地检查参数。命令能否执行、可读取哪些数据，取决于服务端授权。

## 连接 MMOS

用 `mmos-cli profile list` 查看当前环境，核对 `active` 对应的 `origin`。市场版新用户直接执行下方登录命令。若之前已选测试环境，需要切回正式站时，先确认 `prod` 对应 `https://mmos.muchenai.com`，再执行 `mmos-cli profile use prod`。同名的已有配置不会被覆盖。

仅独立安装包首次使用或添加其他环境时需要配置地址。执行 `mmos-cli profile add work --url https://mmos.muchenai.com` 和 `mmos-cli profile use work`，按需替换环境名与地址。仅本机回环地址允许使用 HTTP。各环境分别授权。

登录时按终端提示打开网页并核对确认码。

```sh
mmos-cli auth login --scopes all:read
mmos-cli whoami
mmos-cli project list --limit 20
mmos-cli auth logout
```

- `all:read` 只申请普通只读权限。从 0.2.1 起，省略 `--scopes` 会申请所有已开放操作，含写入和敏感读取。网页可取消部分授权。已有委托不会随升级扩大范围，调整时先退出再登录。
- `whoami` 显示实际委托范围，`capabilities` 显示服务端命令目录。每次请求仍受员工当前权限和数据范围限制。高风险操作需要在网页单独确认计划。
- 配置目录默认为 `~/.mmos-cli`，可通过 `MMOS_CLI_HOME` 隔离。凭据保护依赖 Windows DPAPI、macOS 钥匙串或 Linux Secret Service（需要 `secret-tool` 和已解锁的密钥环）。
- 写入结果不明确时，保留原命令 ID 和幂等键，用 `mmos-cli operation result --command-id ID --idempotency-key KEY` 查询回执。避免重复提交。

## 开发与验证

```sh
pnpm install --frozen-lockfile
pnpm verify:static
pnpm build
node dist/main.js --help
```

Windows 使用 `pnpm test` 运行完整套件，包含真实 DPAPI 和本机 HTTP 服务测试。Linux 和 macOS 使用 `pnpm test:portable`，跳过依赖 Windows 凭据存储的用例。两条命令都会构建并检查市场目录，CI 还会在源码目录外离线安装普通包。

## 更新服务端契约

命令清单和认证类型由 [MMOS2.0](https://github.com/muchenai/MMOS2.0) 生成。只有更新契约的维护者需要本地 MMOS2.0 仓库和 Git。先确认目标提交已包含服务端生成的清单和 API 类型，然后在本仓库运行以下命令。把示例路径和提交号换成目标版本。

```sh
pnpm contracts:sync "../MMOS2.0" 94989c1eb70ebdb331c307ae2674f0bd3c7d8c69
git diff --stat
pnpm verify:static
pnpm test:portable
```

同步脚本从同一个 Git 提交读取 `contracts/cli/manifest.json` 和 `packages/api-client/src/generated/schema.d.ts`，更新本仓库的 `src/manifest.json` 和 `src/auth/schema.ts`。后者首行记录来源提交。脚本只提取配对和令牌刷新所需的三个类型，忽略原仓库未提交的改动。两份快照应一起审阅、测试和提交。日常构建不拉取远端文件。
