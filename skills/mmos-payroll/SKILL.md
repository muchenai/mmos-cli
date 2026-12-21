---
name: mmos-payroll
description: Query and operate MMOS payroll Phase 1 & Phase 2 workflows (entities, profiles, social security, subsidies, attendance fusion, commissions, housing fund & intern liability coverage, funding forecasts, monthly salary trial, statutory tax/fund imports, tax filings, closing, and payslips).
---

Use `mmos-cli schema --domain payroll --list` (and `org.calendar.statutory-paid.*` under `--domain organization`) to inspect all 185 payroll commands and parameter schemas.

## Rules & Workflows

1. **Privacy, Permissions & Audit**: Never write plaintext salary figures, bank card numbers, or full ID numbers to external logs or scratch files. Sensitive operations require `payroll.*` all-scope grants (`payroll.export_sensitive_payroll` for plaintext reveals/exports), and commands with `confirmation_mode: "session"` require `operation plan` -> `operation confirm`.
2. **Cost Grades & Position Costs**:
   - Cost-grade rates: `payroll.cost-grade-rates.list [--month YYYY-MM]` and Session-confirmed `payroll.cost-grade-rates.update`.
   - Position costs: `payroll.position-cost.{list,options,summary,changes}`, `payroll.position-cost.batch.{preview,apply}`, `payroll.position-cost.import.{upload,apply}`.
3. **Phase 1 Foundations (Entities, Profiles, Cards, Social Security, Subsidies, Attendance Fusion)**:
   - Payroll entities & scopes: `payroll.entities.*` and `payroll.tax-filings.scope.*`.
   - Salary profiles & versions: `payroll.profile.{list,get,create}`, `payroll.profile.version.create`, `payroll.profile.conflict.resolve`, `payroll.profile.line-segment.add`, `payroll.profile.identity.save`, `payroll.card.*`.
   - Social security (5 insurances): `payroll.social.*` (profiles, change tasks, payment imports, monthly reconciliation, overdue company-borne ledger).
   - Subsidies & retention tenure: `payroll.subsidies.*` and `payroll.retention.*`.
   - Attendance fusion & seal: `payroll.attendance-fusion.*` (precheck, baseline freeze, resigned import, fuse, seal).
4. **Phase 2 Core Loops (Coverage, Commissions, Funding, Monthly Trial, Statutory, Closing, Payslips)**:
   - Statutory paid holidays (`N`): `org.calendar.statutory-paid.{get,save}` (`--company-id`, `--month YYYY-MM`, `--paid-dates`, `--source-ref`).
   - Housing fund & intern liability coverage: `payroll.coverage.desk`, writes `payroll.coverage.{config,generate,profile,request,submit,bill-stage,incident-note}`, Session-confirmed `payroll.coverage.{receipt,bill-confirm,export,retry}`, and multipart `payroll.coverage.{evidence,bill-import,incident-file}`.
   - Profit commissions & PM loss carry-forward: `payroll.commissions.*` (Phase 1 workbench) and `payroll.profit-commissions.*` (Phase 2 batches, losses, allocations, publication).
   - 8-9th big-number funding forecast (with 3 attached employer estimates + income tax): `payroll.funding.{list,detail,generate,retry-notice}`.
   - Monthly salary trial (58 columns `A`..`BF`): `payroll.monthly-trial.{get,save-adjustment,import-arrears}` and `payroll.monthly-trial.rate-approve` (when mid-month rate changes occur with `O < L`).
   - Statutory tax/fund imports & multi-entity tax filings: `payroll.statutory.*` and `payroll.tax-filings.*`.
   - Salary closing & Feishu terminal/correction approval: `payroll.closing.{dashboard,collect-native,prepare,bind-approval,sync-approval,waive-tax,archive,reopen,approval-attachment}` (`reopen` is Session-confirmed and requires a verified Feishu correction approval).
   - Payslip register & bank/tax settlements: `payroll.payslips.{list,summary,reconcile,retry-generation,deliver,retry-delivery,resolve-dispute,bank-options,export}`.
