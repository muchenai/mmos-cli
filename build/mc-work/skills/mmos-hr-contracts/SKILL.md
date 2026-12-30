---
name: mmos-hr-contracts
description: Manage MMOS onboarding and historical contracts, renewals, templates, dispatch rules, signing entities, Fadada batches, certificates and school documents.
---

# mmos-hr-contracts — 合同、续签、证明与学校文件

使用 `mmos-cli schema --domain hr --search contract` 或 `--search renewal` 查看精确参数与响应结构。

## 1. 入职合同台账（`hr:contract:read` / `hr:contract:manage`）

- 查询：`hr onboarding-contract list`、`hr onboarding-contract page`
- 下载/批量导出（须提供 `--output PATH`）：
  - `hr onboarding-contract pdf --onboarding-id ID --output contract.pdf`
  - `hr onboarding-contract export --data @ids.json --output contracts.zip`
- 高危操作（强制 ERP Session 确认）：`hr.onboarding-contract.recover-task`、`hr.onboarding-contract.verify-retry`、`hr.onboarding-contract.relaunch`、`hr.onboarding-contract.termination`、`hr.onboarding-contract.terms`

## 2. 历史合同台账（`hr:contract:read` / `hr:contract:write` / `hr:contract:manage`）

- 查询与原件下载：`hr historical-contract list/people/changes`、`hr historical-contract pdf --output ...`、`hr historical-contract export --output ...`
- 新增与更正（multipart 协议，**PDF 附件可选**，上限 10 MB）：
  - `hr historical-contract create --data @contract.json [--file scanned.pdf] --idempotency-key KEY`
  - `hr historical-contract update --contract-id ID --data @update.json [--file new.pdf] --idempotency-key KEY`
- 删除与恢复（强制 ERP Session 确认）：`hr.historical-contract.delete`、`hr.historical-contract.restore`

## 3. 合同续签（`hr:renewal:read` / `hr:renewal:write` / `hr:renewal:manage`）

- 只读与下载：`hr renewal list`（支持 `--page-all`）、`hr renewal get --renewal-id ID`、`hr renewal pdf --renewal-id ID --output renewal.pdf`
- 普通写：`hr renewal discover`、`hr renewal confirmer assign`
- 高危决策与签署（强制 ERP Session 确认，计划摘要自动脱敏不展示薪资金额）：
  - `hr.renewal.signing`、`hr.renewal.transfer-to-hr`、`hr.renewal.employee-decision`、`hr.renewal.pm-decision`、`hr.renewal.restart`、`hr.renewal.manual-result`、`hr.renewal.manual-complete`

## 4. 电子合同模板、派发规则、批量发起与法大大签署（2.18）

- **合同模板与版本**（`hr:contract-template:read` / `manage`）：
  - 查询与变量目录：`hr contract-templates list/get/variables/versions`（`get` 支持 `--id` 别名映射到 `--template-id`）。
  - 创建模板与上传新版底稿（multipart，**`--file PATH` 必填**，上限 10 MB）：`hr contract-templates create --code CODE --name NAME --contract-type TYPE --file tpl.docx --idempotency-key KEY`、`hr contract-templates versions upload --template-id ID --file tpl.docx --idempotency-key KEY`。
  - 下载与 PDF 预览（须提供 `--output PATH`）：`hr contract-templates versions download`、`hr contract-templates versions preview-pdf`。
- **派发规则与签约主体**：`hr.contract-dispatch-rules.*`、`hr.contract-signing-entities.*`。
- **合同批次、法大大签署与场景**（`hr:contract-batch:read` 与 `hr:contract-scenario:read` 为受限只读 scope，`all:read` 不包含）：
  - `hr.contract-batches.*`（`get` 支持 `--id` 别名映射到 `--batch-id`，`preview-pdf` 须提供 `--output PATH`）、`hr.contracts.*`、`hr.contract-scenarios.*`。
  - 跨公司换签先查 `hr.contract-scenarios.person-contracts.list`，再用 `cross-company-resign.batch-preflight` 逐人核对后按授权 `batch-dispatch`。社保专项确认用 `hr.contract-scenarios.social-security-confirmations.batch-create`。
  - 用 `hr.contract-batches.get` 核对失败明细。仅明确失败且未建任务时用 `items.retry`，退回来源申请用 `items.rollback-source`，均传 `batch_id`、`item_id` 和幂等键。

## 5. 证明与学校文件

- `hr.certificate-templates.list`、`hr.certificate-applications.list`、`hr.certificate-records.list`、`hr.school-documents.list` 按 `--offset` 和 `--limit` 分页。受限读取权限分别按需申请 `hr:certificate-template:read`、`hr:certificate-dispatch:read`（申请与记录）、`hr:school-document:read`。
- 证明底板、模板、新版本和学校文件上传须传 `--file PATH`（上限 10 MiB），`hr.school-documents.seal` 的附件可选。下载证明 PDF 或学校文件须传 `--output PATH`。
- 合同和证明批次分别用 `hr.contract-batches`、`hr.certificate-batches`。先 `preflight`，再 `preview-pdf --output PATH`，核对样例与名单。取回执 `data.preview_fingerprint`、`data.sample_person_id`，可用 `data.sample_item_key` 核对明细。仅证明还需 `data.preview_token`，通过 `--data -` 在内存中传递，不记日志或外传。仅在明确授权发送后，按原名单、指纹和样例人员执行 `dispatch --idempotency-key KEY`。证明将通过飞书单聊发送，预览失效须重新预检和预览。
