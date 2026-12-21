# MMOS CLI 维护与上架

## 渠道与技能基线约定

- **单一推荐渠道**：终端用户与 MC Work 员工统一通过**沐晨市场**安装与升级 `mmos-cli` 及内置指南，禁止与 `npm install --global @muchenai/mmos-cli` 双渠道并存，避免市场目录在 `PATH` 中遮蔽 npm 全局版引发版本冲突，以及本地手工副本与市场包 skills 漂移。
- **Windows 入口约定**：Windows PowerShell 默认脚本策略会拦截 npm 全局生成的 `.ps1` 包装脚本；沐晨市场与 Windows 命令行统一沿用 `.cmd` 入口（`mmos-cli.cmd`）。
- **Skills 权威基线**：仓库根目录 `skills/` 为 19 个随仓技能的唯一权威源；`pnpm build:market` 会自动校验技能清单完整性、YAML frontmatter 与 LF 换行符，并将 `skills/*/SKILL.md` 逐字节同步到 `build/mc-work/skills/`，单测同时强制核验零差异。

## 发布前检查

1. 服务端命令或认证字段变更时，在独立仓库执行 [契约同步](../README.md#更新服务端契约)，核对目标 MMOS 部署与所选提交。在已有命令未改变的前提下，服务端新增命令不会影响旧版客户端。新命令需要更新 CLI 后才能使用。
2. 保持市场标识和命令名 `mmos-cli` 不变，递增根目录 `package.json` 的版本，并更新安装示例。构建自动生成扩展清单、配套总入口和程序版本。总入口正文在 `market/guide.md`。
3. 在仓库根目录运行下面的检查。Windows 使用完整套件，其他平台将最后一条改为 `pnpm test:portable`。

```sh
pnpm install --frozen-lockfile
pnpm verify:static
pnpm test
```

单独生成市场目录可运行 `pnpm build:market`。检查文件数、大小与文本总量，确认没有个人配置、缓存、凭据、调试数据或额外文件。客户端 2.1.12 的限制为 200 个文件、单文件 1 MiB、总计 4 MiB、文本 40 万字符。市场还会执行独立的安全审核。

跨仓联调时，将 `MMOS_CLI_ENTRY` 设为 `build/mc-work/dist/main.js` 的绝对路径，在 MMOS2.0 根目录按其联调手册运行 `pnpm test:e2e:cli`。普通包的入口为 `dist/main.js`。两者都使用独立测试配置和试验数据库。

## 从 GitHub 导入

使用已开通模型权限的企业账号，进入「沐晨市场 → 上传扩展 → CLI 工具 → 从 Git 导入」。

| 字段 | 填写内容 |
| --- | --- |
| HTTPS 仓库地址 | `https://github.com/muchenai/mmos-cli.git` |
| 分支 | `main` |
| 子目录 | `build/mc-work` |
| 自动跟进 Git 版本 | 需要市场定期检查新版时开启 |
| 首次可见范围 | 仅自己可见 |

市场读取提交里的文件，不执行构建脚本。[发布目录](../build/mc-work) 根部应直接看到 `muchen-extension.json` 和 `SKILL.md`。也可以手动选择同一个本地文件夹。`pnpm pack` 生成的 tgz 供独立安装使用。市场可见范围只影响市场内分发，GitHub 上的源码和构建产物均为公开内容。

- 建议分类选「通用」，单独使用该标签。图标选 [icon.png](icon.png)，由 MMOS2.0 的品牌图标导出。需要官方标记时联系管理员。
- 简介可用「按员工授权查询和办理项目、审批、财务和人事业务，提供命令参数预检和 19 个业务指南。」
- 使用说明可用「新装默认连接正式环境 https://mmos.muchenai.com，无需填写地址。升级保留已有环境。可在新对话中说『请帮我用普通只读权限登录 MMOS』，按提示通过浏览器授权。工具从当前 MMOS 服务获取只读 JSON 命令清单，经校验后缓存在当前用户目录，用于参数查询和离线预检。高风险操作需本人在网页单独确认。」
- 首次明确选择「仅自己可见」。静态扫描和 AI 审核通过后，安装 CLI 与指南，在新对话校验版本、技能读取、只读授权、清单同步、查询和撤销。使用合成数据验证写操作。通过后再按授权提交「全公司可见」版本。当前可见范围不支持指定小组。

## 更新与恢复

0.3.0 已同步至 MMOS2.0 `a8d6256d` 命令清单（909 条命令、293 个 scope，覆盖 2.17 薪酬全链路、2.18 电子合同与法大大签署、2.19 统一立项与审计导出），并适配了 `file.upload` 可选 `project_id`（`REQUIREMENT_ATTACHMENT`）、`file.download` 扩展参数命令下载路由及 `hr.contract-templates.*` 必填 `--file` 上传协议。注意：市场版强校验命令数与清单 SHA-256，推送主干并触发市场更新前需确认正式环境 `https://mmos.muchenai.com` 已部署对应 909 命令版本的 MMOS2.0 服务端；再次同步契约时，先比较所有命令的输入、权限和确认要求，再决定是否需要保留历史兼容摘要；未知的清单仍会被拒绝。

更新版本后运行 `pnpm build:market`，确认扩展清单版本与 `node build/mc-work/dist/main.js --version` 一致。将源码和 `build/mc-work` 一起提交。CI 会重新构建并检查发布目录有无遗漏。推送前检查差异，避免将个人配置、凭据或业务数据放入公开仓库。

已开启自动跟进时，市场约每小时检查一次 `main`。目录内容变化后按原可见范围发起新版本审核。固定提交不会跟进新版。未开启时可从「我的上传 → 上传新版本」手动提交。审核期间继续提供上一个通过的版本，员工需在市场点击更新。

个人配置、缓存和系统凭据独立于安装目录。升级不延长授权有效期，也不会扩大已有授权。用 `mmos-cli doctor` 或 `mmos-cli whoami` 检查状态，必要时重新登录。新版本清单变化时用 `mmos-cli schema sync` 更新缓存。

### 服务端驱动版本更新提示（内网友好）

CLI 每次请求会携带 `X-MMOS-CLI-Version` 与 `X-MMOS-CLI-Distribution` 请求头；无需访问公网 GitHub/npm，只要 MMOS2.0 服务端在 `/api/v1/iam/cli/session` 响应头返回 `X-MMOS-CLI-Latest-Version` / `X-MMOS-CLI-Min-Version`（或在 JSON `data`/`meta` 中返回 `latest_cli_version` / `min_cli_version`），`mmos-cli doctor`（含未登录态 401 探测）与 `mmos-cli whoami` 即可自动在 `data.update` 中输出 `update_available`、`update_required`、`status` 及沐晨市场升级指引。

安装失败时检查旧版是否仍可用。如发布后发现业务问题，先下架避免继续安装，再基于稳定代码和兼容的服务端契约递增版本、验证并重新提交。下架不会移除员工已安装的版本。

参考 [沐晨市场使用说明指南](https://zx6w57w0j34.feishu.cn/docx/PSnbdlEJCoavwdxoOQHc80mNn0d)。
