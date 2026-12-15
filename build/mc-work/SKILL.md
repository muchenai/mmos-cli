---
name: mmos-cli
description: MMOS 经营管理工具。按员工授权查询和办理项目、审批、财务、人事等业务。
---

# MMOS 经营管理

员工查询项目、审批、财务、人事、组织和业务数据时使用。先执行 `mmos-cli skills read mmos-shared`，再用 `mmos-cli skills list` 选择对应业务指南，用 `mmos-cli skills read 名称` 查看。

## 首次连接

1. 用 `mmos-cli profile list` 确认环境。没有目标环境时，先向用户确认 MMOS 的 HTTPS 地址，再用 `mmos-cli profile add work --url https://mmos.example.com` 和 `mmos-cli profile use work` 配置。示例地址必须替换。
2. 执行 `mmos-cli whoami`。如需登录，普通查询优先使用 `mmos-cli auth login --scopes all:read --no-wait`。把授权链接和确认码交给员工核对，待本人确认后执行 `mmos-cli auth wait --request-id 请求编号`。省略范围会申请全部已开放权限，含写入及敏感读取。禁止擅自扩大权限。
3. 授权完成后会从当前 MMOS 服务读取只读 JSON 命令清单，校验后缓存到用户配置目录。已有登录或升级后如提示缺少清单，运行 `mmos-cli schema sync`。清单不匹配时停止并检查版本。不要输出凭据或提交本地缓存。

## 办理业务

- 用 `mmos-cli schema --search 关键词 --list` 查找命令，执行前用 `mmos-cli schema 命令ID` 核对参数。先查后办，不猜测人员或项目 ID。缓存就绪后 `--dry-run` 只校验本地参数。
- 按员工授权和实际业务权限操作。写入前确认对象和内容，高风险操作必须由本人在 MMOS 网页确认。结果未知时按原命令和原幂等键查询回执，禁止自动重试或换键重发。
