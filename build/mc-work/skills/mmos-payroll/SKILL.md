---
name: mmos-payroll
description: Query and maintain MMOS payroll cost-grade rates, position costs, monthly payroll trial, statutory/social security, subsidies, commissions, arrears, coverage, funding, closing, payslips, settlement, and tax filings.
---

Use `mmos-cli schema --domain payroll --list` (185 commands) to inspect all payroll commands.

## Rules & Workflows

1. **Field-level privacy & restricted scopes**: All `PositionCost*` and payroll responses carry live field-level access; masked or invisible salary/cost figures remain `null` and must never be replaced with `0`. Payroll Phase 2 read/export scopes (`payroll:monthly-trial:read`, `payroll:statutory:read`, `payroll:subsidies:read`, `payroll:commissions:read`, `payroll:social-security:read`, `payroll:coverage:read`, `payroll:funding:read`, `payroll:closing:read`, `payroll:payslips:*`, `payroll:settlement:export-read`, `payroll:tax-filings:*`, `payroll:arrears:template`, `payroll:profit-commissions:*`) are restricted and excluded from `all:read`; add them explicitly when using `--scopes`. Never log salary/cost payloads to external files.
2. **Cost-grade rates**: Read via `payroll.cost-grade-rates.list [--month YYYY-MM]` and update via Session-confirmed `payroll.cost-grade-rates.update` using the exact `expected_version` string and decimal string `daily_rate`.
3. **Position costs batch & file import**:
   - Query via `payroll.position-cost.{list,options,summary,changes}`; preview via `payroll.position-cost.batch.preview`, apply via Session-confirmed `payroll.position-cost.batch.apply` with exact `preview_digest`, and retry downstream recalculations via `payroll.position-cost.changes.retry`.
   - File import: upload via `payroll.position-cost.import.upload` (`--file PATH --idempotency-key KEY`) to obtain `archive_id`, then preview/apply via Session-confirmed `payroll.position-cost.import`.
4. **Monthly payroll lifecycle (2.17 Phase 1/2)**:
   - **Trial & attendance fusion**: `payroll.monthly-trial.*` and `payroll.attendance-fusion.*` (resigned import uses multipart `--file`).
   - **Statutory & social security**: `payroll.statutory.*` (`stage` uses multipart `--files`), `payroll.social-security.*` (`tasks.complete` uses `--receipt`, `payments.preview/confirm` use `--files`).
   - **Subsidies, commissions, arrears & commercial coverage**: `payroll.subsidies.*`, `payroll.commissions.*`, `payroll.arrears.*` (`template` download requires `--output`), and `payroll.coverage.*` (multipart `--file` evidence/bill/incident uploads).
   - **Funding, closing, payslips, settlement & tax filings**: `payroll.funding.*`, `payroll.closing.*`, `payroll.payslips.*`, `payroll.settlement.*`, and `payroll.tax-filings.*` (`download`/`export` commands require `--output PATH`). All high-risk finalize, lock/reopen, payment confirm, and batch apply mutations enforce `confirmation_mode="session"` via `operation plan/get/execute`.
