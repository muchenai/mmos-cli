---
name: mmos-payroll
description: Query and maintain MMOS payroll cost-grade rates, position costs, monthly payroll trial, statutory/social security, subsidies, commissions, arrears, coverage, funding, closing, payslips, settlement, and tax filings.
---

Use `mmos-cli schema --domain payroll --list` (206 commands) to inspect all payroll commands.

## Rules & Workflows

1. **Field-level privacy & restricted scopes**: All `PositionCost*` and payroll responses carry live field-level access; masked or invisible salary/cost figures remain `null` and must never be replaced with `0`. Payroll Phase 2 read/export scopes (`payroll:monthly-trial:read`, `payroll:statutory:read`, `payroll:subsidies:read`, `payroll:commissions:read`, `payroll:social-security:read`, `payroll:coverage:read`, `payroll:funding:read`, `payroll:closing:read`, `payroll:payslips:*`, `payroll:settlement:export-read`, `payroll:tax-filings:*`, `payroll:arrears:template`, `payroll:profit-commissions:*`) are restricted and excluded from `all:read`; add them explicitly when using `--scopes`. Never log salary/cost payloads to external files.
2. **Cost-grade rates**: Read via `payroll.cost-grade-rates.list [--month YYYY-MM]` and update via Session-confirmed `payroll.cost-grade-rates.update` using the exact `expected_version` string and decimal string `daily_rate`.
3. **Position costs batch & file import**:
   - Query via `payroll.position-cost.{list,options,summary,changes}`; preview via `payroll.position-cost.batch.preview`, apply via Session-confirmed `payroll.position-cost.batch.apply` with exact `preview_digest`, and retry downstream recalculations via `payroll.position-cost.changes.retry`.
   - File import: upload via `payroll.position-cost.import.upload` (`--file PATH --idempotency-key KEY`) to obtain `archive_id`, then preview/apply via Session-confirmed `payroll.position-cost.import`.
4. **Cost grade center**: use `payroll.cost-grade-center.reevaluations.preview` to review the target month. Keep the batch ID and preview digest for a separate `payroll.cost-grade-center.reevaluations.publish` plan. Check the reason and high-risk confirmation before execution. Detailed results require `payroll:cost-grade-center:sensitive:read`.
5. **Monthly payroll lifecycle**:
   - **Commission files**: use `payroll.commissions.cost-evidence.template` or `payroll.commissions.assessments.template` with `--output PATH`. Request `payroll:profit-commissions:template` separately. Use `cost-evidence.upload` or `assessments.parse` with `--month YYYY-MM --file PATH`.
   - **Entities & profiles**: `payroll.entity.list`, `payroll.profile.detail`, `payroll.profile.version.create`. Use the current version when resolving a profile conflict.
   - **Paid holidays & trial**: inspect `org.calendar.statutory-paid.get` by company and month. For `org.calendar.statutory-paid.save` supply the source reference and check the paid dates. Review `payroll.monthly-trial.list` and `payroll.monthly-trial.reconcile` before `payroll.monthly-trial.rate-approve` (current version, source reference and reason).
   - **Attendance fusion**: `payroll.attendance-fusion.precheck.run`, `baseline.freeze`, `build`, `seal`. Resigned import uses multipart `--file`.
   - **Statutory & social security**: `payroll.statutory.*` (`stage` uses multipart `--files`), `payroll.social-security.*` (`tasks.complete` uses `--receipt`, `payments.preview/confirm` use `--files`).
   - **Subsidies, commissions & arrears**: `payroll.subsidies.*`, `payroll.commissions.pm-losses.list`, `payroll.commissions.trial`, `payroll.arrears.template` (download with `--output`).
   - **Coverage**: inspect `payroll.coverage.workspace` and `payroll.coverage.precheck` before generation. Use `payroll.coverage.config` for policy changes, `payroll.coverage.incident-note` for notes and `payroll.coverage.incident-file` for evidence (`--file`). Receipt, bill confirmation, export and retry require a session plan.
   - **Funding & closing**: check `payroll.funding.list` and `payroll.closing.status`. For `payroll.closing.lock`, verify the calculation ID, digest and approval reference. Reopening requires a session plan with the current revision, version, reason and approval reference.
   - **Payslips, settlement & tax filings**: for `payroll.payslips.*`, `payroll.settlement.*` and `payroll.tax-filings.*`, inspect the export job status before requesting `download --job-id ID --output PATH`. Only file downloads take `--output`.
