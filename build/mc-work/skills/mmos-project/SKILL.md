---
name: mmos-project
description: Read MMOS requirements, applications, projects and trials.
---

Use requirement list/get/available and application list/get/summary for the corresponding visibility ranges. Use trial get with --project-id (or --id alias). Use project +brief --id for independently authorized project, trial, quotation, acceptance and settlement sections. Read each status and read_at. Multiple queries have no shared snapshot. SUBPROJECT trial is not_applicable and must never trigger creation of missing ordinary stages.

Follow `mmos-shared` for login scopes, `mmos-cli schema` discovery, bounded pagination (`--page-all`, exit 12), explicit idempotency keys, `operation plan/get/execute` (exit 10 for pending confirmation), and `EXECUTION_OUTCOME_UNKNOWN` recovery (exit 6).

M2 supports requirement create/update/submit/claim, application update/submit/withdraw and project update. Use requirement options for customer IDs and labels. Application writes support ordinary projects. PATCH transmits explicitly supplied fields, including null and false. Query the schema and preserve the current version.

Upload a project or requirement file using `mmos-cli file upload [--project-id ID] --purpose PURPOSE --file PATH --idempotency-key KEY` after explicitly authorizing `file:write` (and `requirement:write` for `REQUIREMENT_ATTACHMENT`, where `--project-id` is optional). Read `schema file.upload` for the current purpose list. Download project, requirement, or application attachments with `mmos-cli file download --id ID --output PATH [--requirement-id ID] [--application-id ID] [--submission-round N] [--preview]`. Uploads stream multipart and return a minimal file receipt. Recover uncertainty with `file upload-result --idempotency-key KEY`, preserving the original bytes, filename, parameters and key. NOT_OBSERVED does not prove the request never ran. Read `mmos-shared` for size/time limits and Session-confirmed cleanup of the employee's unreferenced CLI uploads.

Sensitive operations include requirement.unpublish, application.direct-initiate, application.force-withdraw, project.reassign, project.member-permissions.update, project.company.change, project.signing.update, trial.result, trial.correction, quotation.amendment.submit/withdraw, quotation.adjustment.resolve, and acceptance.tax-correction.create. trial.result and trial.correction use trial_id. Query trial resources with `trial resources --trial-id ID --kind recommendation` or `--kind secondment`. Use `requirement.attachment.ocr-extract` (requires `requirement:ocr`) for OCR extraction of requirement attachments and `application.new-people-options` for candidate selection. Project delivery supports pause/resume across active projects with live permissions, and confirm-operating on rev7 projects for the current PM. Legacy V1 manual delivery transitions and V1 acceptance confirm/customer-return/void commands have been retired; acceptance reviews use approval.acceptance.approve/return. Use `schema --domain project --list` to inspect current operations.

手动结束项目仅限网页。请在项目详情的“更多操作”中选择“项目结束”，核对项目并填写原因。`project.manual-close` 仅供查看契约。

用 `mmos-cli schema project.create --replacements` 查看立项入口。新增统一立项入口 `application.unified`（支持 `SAVE`/`SUBMIT`/`DIRECT` 模式，覆盖主项目与子项目统一立项）。第 7 版起，普通项目亦可由 PM 通过 `requirement.claim` 承接需求，按申请 ID 与当前版本用 `application.submit` 提交，再由审批人按本人待办办理。早期流程支持 `application.pmo.create` 代发起，已有申请按其可用操作决定是否使用 `application.direct-initiate`。

带 `parent_id` 的子项目先用 `subproject.inheritance` 读取父项目的 `parent_version` 和 `inheritance_token`。用 `subproject.application.save` 建草稿时，下面两行分别是 PM 和 PMO 的参数示例。把示例 ID、版本和令牌换成本次查询的值。PMO 还要选取有资格负责该项目的 `pm_id`，继承结果有 `default_pm_id` 时可核对后选用。

```json
{"parent_id": 42, "parent_version": 3, "inheritance_token": "本次继承令牌", "project_name": "第一批数据复核"}
```

```json
{"parent_id": 42, "parent_version": 3, "inheritance_token": "本次继承令牌", "project_name": "第一批数据复核", "pm_id": 17}
```

编辑已有草稿时同时传原 `application_id` 和当前 `version`。从项目详情创建的草稿保留原父项目，可省略 `entry_source` 和 `entry_parent_id`；显式传值时必须与原草稿一致。已提交的申请不能作为草稿编辑。保存结果中 `can_submit` 为真时用 `subproject.application.submit` 提交待审，`can_direct_initiate` 为真时可用 `subproject.application.direct-initiate` 直接立项。两项操作都使用该申请的 ID 和版本。提交后，审批人用 `approval.get` 比对 `application.inheritance_snapshot.snapshot` 中的父项目冻结值和 `application.snapshot` 中的申请值，再按 `application.version` 用 `approval.subproject.approve` 办理。

旧 `quotation.signing.confirm` 改按项目登记签单。手上只有报价 ID 时，先查 `quotation.get` 取得 `project_id`。用 `project.signing.get` 核对 `required` 和项目签单版本。需要签单时，用 `project.signing.update` 提交该项目的签单文件；修改已确认资料必须填 `reason`。确认页核对的是附件记录，首次执行还会检查存储中的文件。若提示计划失效，先按原键查回执，再核对项目和附件；文件已丢失时重新上传并另建计划。

旧 `acceptance.group.approve` 改为逐张办理。从 `approval.pending-inbox` 取得本人验收待办的 `approval.id`，用该 ID 查询 `approval.get`，读取 `acceptance.version`。普通项目用 `approval.acceptance.approve` 提交 `task_id` 和这个版本。收件箱的 `assignment_version` 仅记录分派变更。子项目由同一办理人在 ERP 的“我的待办”中打开对应的“审批待办”办理。
