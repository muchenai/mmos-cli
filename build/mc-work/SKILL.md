---
name: mmos-cli
description: MMOS 经营管理工具。按员工授权查询和办理项目、审批、财务、人事等业务。
---

# MMOS 经营管理

员工查询项目、审批、财务、人事、组织和业务数据时使用。先执行 `mmos-cli skills read mmos-shared`，再用 `mmos-cli skills list` 选择对应业务指南，用 `mmos-cli skills read 名称` 查看。

## 首次连接与排查

1. 执行 `mmos-cli doctor`（未登录也可直接运行），一次核对当前 `profile`、`origin`、CLI 版本、安装渠道、服务端连通性、CLI 开关状态、登录态及服务端返回的版本更新状态（`data.update`）。若 `update.update_available` 或 `update.update_required` 为真，提示员工前往沐晨市场更新 `mmos-cli`。新装市场版默认连接正式环境 `https://mmos.muchenai.com`（`prod`），无需询问或填写地址。升级保留原环境。若当前地址不同，先告知员工当前环境，按其选择继续。仅在员工要求切换且已核对 `prod` 地址为正式站时执行 `mmos-cli profile use prod`。
2. 如 `doctor` 显示未登录，普通查询优先使用 `mmos-cli auth login --scopes all:read --no-wait`。把授权链接和确认码交给员工核对，待本人确认后执行 `mmos-cli auth wait --request-id 请求编号`。省略范围会申请全部已开放权限，含写入及敏感读取。禁止擅自扩大权限。若返回 HTTP `403`（`CSRF_REJECTED` / `GATEWAY_REJECTED`）或 HTTP `503`（`CLI_UNAVAILABLE` / `SERVICE_UNAVAILABLE`），先按 `error.http_status`、`error.response_summary` 与 `error.hint` 排查网关/CSRF 或服务端 CLI 开关，禁止反复更换 `--scopes` 盲目重试。
3. 授权完成后会从当前 MMOS 服务读取只读 JSON 命令清单，校验后缓存到用户配置目录。已有登录或升级后如提示缺少清单，运行 `mmos-cli schema sync`。清单不匹配时停止并检查版本。不要输出凭据或提交本地缓存。

## 办理业务

- 用 `mmos-cli schema --search 关键词 --list` 查找命令，执行前用 `mmos-cli schema 命令ID` 核对参数。高频单主键 `get` 子命令兼容 `--id` 别名（如 `output jobs get --id 854` 等价于 `--job-id 854`），传入非法参数时可按 `UNSUPPORTED_FLAG` 的 `hint` 建议修正。先查后办，不猜测人员或项目 ID。缓存就绪后 `--dry-run` 只校验本地参数。
- Windows 终端若 PowerShell 策略拦截 `.ps1`，请直接调用 `mmos-cli.cmd`（沐晨市场单一渠道安装默认使用 `.cmd` 入口，请勿与 npm 全局版并存）。
- 按员工授权和实际业务权限操作。高风险操作先用 `operation plan` 核对影响范围。`PENDING` 需本人在 MMOS 网页确认。`CONFIRMED` 表示计划已确认，仍需明确授权后单独执行。结果未知时按原命令和原幂等键查询回执，禁止自动重试或换键重发。
