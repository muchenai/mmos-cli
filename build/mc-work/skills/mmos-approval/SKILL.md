---
name: mmos-approval
description: Read employee-visible MMOS approval tasks.
---

Use `approval list --tab PENDING|HANDLED|INITIATED|TEAM_HANDLED` (supports `--search`, `--task-type`, `--result`, `--initiator`, `--handler`, `--date-from`, `--date-to`), `approval get --id`, and `approval progress` to inspect employee-visible tasks and live workflow progress. approval count also includes startup, operating and signing work items from the domain service. Its count can differ from approval list count. Treat unknown task types as safe display-only records. work +today combines current employee-visible pending approvals and an independently authorized project summary (covering all visible projects, each section using its own live scope and domain authorization). Read partial and every section status before acting.

Inspect exact parameters via `mmos-cli schema --domain approval --list` and `mmos-cli schema ID`, and follow `mmos-shared` for login scopes, bounded pagination (exit 12), `operation plan/get/execute` (exit 10 for pending confirmation), and `EXECUTION_OUTCOME_UNKNOWN` recovery (exit 6).

Use `approval review --task-id ID --version N --decision approve|return` to read the real task and obtain the fixed Session-confirmed plan command. Supported real task types map to independent Session-confirmed commands: `approval.application`, `approval.subproject`, `approval.quotation`, `approval.acceptance`, `approval.output-backfill`, `approval.attendance-month`, `approval.quotation-amendment`, `approval.contract-renewal`, and `approval.recruitment-request` (`approve`/`return`). Each operation has an independent scope. Pass `task_id` and `version` in the plan payload, acceptance periods when applicable, and optional `business_changes` / `edit_reason` on initiation approvals (`approval.application.*` / `approval.subproject.*`) via `--data @payload.json`. The server rechecks the real task type on every call.

Use `approval.pending-inbox`, `approval.count-summary`, `approval.pm-todos`, `approval.routing.*`, `approval.reassignment.*`, and `approval.quotation-policy.*` for inbox summaries and approval governance. Saving routing policies, reassigning tasks, and saving quotation policies require ERP Session confirmation (`confirmation_mode="session"`).
