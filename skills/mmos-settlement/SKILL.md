---
name: mmos-settlement
description: Read MMOS invoices, receipts, receivables and billing requests.
---

Use settlement invoices/receipts/receivables/billing-requests and settlement summary --project-id. Use receivables --outstanding-only to request the server projection. Financially invisible fields remain null. Never convert them to zero or recompute money using binary floating point. File download requires an exact file ID and --output local-path. Server filenames never choose local paths. Existing output files require explicit --overwrite.

Follow `mmos-shared` for login scopes, `mmos-cli schema` discovery, bounded pagination (`--page-all`, exit 12), explicit idempotency keys, `operation plan/get/execute` (exit 10 for pending confirmation), and `EXECUTION_OUTCOME_UNKNOWN` recovery (exit 6).

Use decimal strings for every amount. settlement.invoice.register-receipt sets cumulative_amount on an invoice. settlement.income.create records actual income and settlement.income.allocate adds allocations using cash_entry_id. Preserve these field and ID meanings. invoice.reverse rechecks all related projects. Income creation and invoice receipt registration require a valid bank_account_id. Income creation accepts paired transaction_reference and reference_scope. Field access is rechecked for previews, execution and receipts.

调用 `settlement.invoice.create`、`settlement.group-invoice.create`、`settlement.billing-request.complete-zero` 或 `settlement.group.complete-zero` 时，CLI 返回 `error.code=COMMAND_NOT_ENABLED`，退出码为 `5`。查询旧命令的 `schema` 可见停用原因 `reason_code=BILLING_APPLICATION_REQUIRED`。已有 PMO 申请时沿用其 ID 和当前版本，仅在缺少申请时用 `billing-application.create` 提交。正金额申请先由财务用 `finance.billing-application.confirm-company` 确认客户公司，再用确认后返回的版本调用 `billing-application.invoice.create` 登记发票。票面日期不得晚于当天，票号不得重复，发票文件不能已关联其他有效发票。全零申请用 `finance.billing-application.complete-zero` 办结。用 `mmos-cli schema --domain settlement --replacements` 查看这些入口的参数和权限。

settlement.receipt.create/allocate are not_enabled legacy operations. Read their replacement guidance. settlement.receipt.reverse and settlement.allocation.reverse have no enabled domain capability. For full cash journal, banking, bank imports, and expense loan offsets, read the `mmos-finance` skill.
