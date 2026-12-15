# MMOS CLI

`@mmos/cli` 提供 `mmos-cli` 命令。这个仓库包含 TypeScript 客户端、命令清单、内置技能和测试。构建和离线查询只需要本仓库。登录和业务操作需要已启用 CLI 的 MMOS 服务，网页授权、权限校验和业务处理由服务端负责。

## 安装

使用 Node.js 22 或更新版本。开发和 CI 使用 Node.js 22.22.2 和 pnpm 10.27.0。有仓库读取权限的用户可以从源码打包安装。

```sh
git clone https://github.com/muchenai/mmos-cli.git
cd mmos-cli
pnpm install --frozen-lockfile
pnpm pack
npm install --global ./mmos-cli-0.2.1.tgz
mmos-cli --version
```

已有安装包时只需运行最后两条命令。安装包包含命令清单和技能，无第三方运行时依赖。Windows PowerShell 限制脚本执行时可使用 `mmos-cli.cmd`。

## 离线试用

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

把示例地址替换为所在环境的 HTTPS 地址。仅本机回环地址允许使用 HTTP。登录后，按终端提示打开网页并核对确认码。

```sh
mmos-cli profile add work --url https://mmos.example.com
mmos-cli profile use work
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

Windows 使用 `pnpm test` 运行完整套件，包含真实 DPAPI 和本机 HTTP 服务测试。Linux 和 macOS 使用 `pnpm test:portable`，跳过依赖 Windows 凭据存储的两个测试文件。CI 还会在源码目录外离线安装打包产物并运行命令。

## 更新服务端契约

命令清单和认证类型由 [MMOS2.0](https://github.com/muchenai/MMOS2.0) 生成。只有更新契约的维护者需要本地 MMOS2.0 仓库和 Git。先确认目标提交已包含服务端生成的清单和 API 类型，然后在本仓库运行以下命令。把示例路径和提交号换成目标版本。

```sh
pnpm contracts:sync "../MMOS2.0" 94989c1eb70ebdb331c307ae2674f0bd3c7d8c69
git diff --stat
pnpm verify:static
pnpm test:portable
```

同步脚本从同一个 Git 提交读取 `contracts/cli/manifest.json` 和 `packages/api-client/src/generated/schema.d.ts`，更新本仓库的 `src/manifest.json` 和 `src/auth/schema.ts`。后者首行记录来源提交。脚本只提取配对和令牌刷新所需的三个类型，忽略原仓库未提交的改动。两份快照应一起审阅、测试和提交。日常构建不拉取远端文件。
