---
name: mmos-acceptance
description: Read MMOS acceptance records.
---

Use acceptance list with --project-id to scope a project and acceptance get --id for details. Preserve workflow_version and version. Different workflow versions have different actions. Query `mmos-cli schema` before interpreting fields. Read status and authorization from the server.

Review individual tasks through `approval.acceptance.approve` or `approval.acceptance.return` using the task ID and `acceptance.version` from `approval.get`. Both `acceptance.batch-approve.preview` and `acceptance.batch-approve` are web-only. Use 验收管理 to check affected projects, periods and taxes before approval.

Follow `mmos-shared` for login scopes, bounded pagination (`--page-all`, exit 12), explicit idempotency keys, `operation plan/get/execute` (exit 10 for pending confirmation), and `EXECUTION_OUTCOME_UNKNOWN` recovery (exit 6).

M2 supports acceptance create/update/submit/withdraw through the existing workflow version services. Monetary amounts are decimal strings. Preserve omitted fields in PATCH and use the manifest key constraints and identity mapping.

Use a decimal string for monetary amounts and preserve omitted versus null fields. Read server evidence, members, downstream effects and the exact fixed decision in the plan. For workflow_version values outside the command restriction, review the available ERP workflow.
