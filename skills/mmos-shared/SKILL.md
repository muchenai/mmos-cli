---
name: mmos-shared
description: Query MMOS using an employee-delegated CLI.
---

Use `mmos-cli --help`, `mmos-cli schema` and `mmos-cli schema ID` to discover supported commands and parameters.
Check the active origin with `mmos-cli profile list`. A fresh MC Work install defaults to production (`https://mmos.muchenai.com`) without asking for a URL. Respect any existing selection. Switch only at the user's request after checking the target URL. A standalone install with no profile needs `mmos-cli profile add work --url URL` with the intended HTTPS origin.
For ordinary queries, run `mmos-cli auth login --scopes all:read --no-wait`. Use narrower scopes such as `project:read` when appropriate. Open verification_uri, check the code and confirm only the intended scopes in the ERP Session.
Finish with `mmos-cli auth wait --request-id ID`. Credentials use OS secure storage (Windows CurrentUser DPAPI, macOS Keychain, or Linux Secret Service via `secret-tool`); authentication fails closed if no OS secure backend is available and never downgrades to plaintext files.
Use JSON output for automation. Preserve request IDs when reporting failures. Never print or copy credential files.
Use `--dry-run` for local parameter validation. It makes no network request.
Use `call ID --data @file.json` or `--data -` for JSON input. For multipart uploads, explicit flags (including `--file`) override JSON fields. Other commands reject conflicting values.
For `file.upload`, use multipart flags with either `file upload` or `call file.upload`. Supply `--project-id ID --purpose PURPOSE --file PATH --idempotency-key KEY`. Include `file:write` if restricting login with `--scopes`.
Employee permissions and object visibility are checked by the server on every call.
If a pairing or refresh response is lost, run auth login again. Logout revokes the current grant remotely.
Exit 12 preserves partial/truncated data. Inspect has_more, next_offset, pages_read and truncated before using paginated results.

Start with `mmos-cli schema` and `mmos-cli schema ID`, then query before deciding. Use exact IDs from responses. Do not guess business fields, enum values, required versions or missing records. Stop on version/state conflict and re-read. For registered M2 writes, use an explicit idempotency key and query `mmos-cli operation result --command-id ID --idempotency-key KEY` after uncertainty. NOT_OBSERVED does not prove no execution. An explicit resend must preserve the identical request and key. Never generate a replacement key automatically. Follow server-required ERP Session confirmation for sensitive actions. Login requests all enabled CLI operations by default, subject to the employee’s current permissions and web consent. Use `auth login --scopes all:read` for ordinary read-only access or pass a narrower list.

Delegation covers every object currently visible to the employee for each granted operation. Permissions and object scope are rechecked on every call. Handle 403 without widening scopes automatically. Inspect pagination has_more, truncated, pages_read and next_offset. `--page-all --max-pages 10` remains bounded. Exit 12 carries usable partial or truncated results.

The bundled manifest lists the current registered operations and independent scopes. `file.upload` uses its manifest revision, `file:write` scope and `upload_receipt` idempotency mode. It streams the local file and preflights a global 20 MiB limit. The server validates actual contents and enforces image 2 MiB and document 20 MiB limits plus project/purpose permissions. Available CLI purposes are EVIDENCE, ACCEPTANCE, PROFIT, SIGNING and INVOICE. EVIDENCE requires an image. OUTPUT is excluded.

An upload can have succeeded when its response is lost. Preserve `file.upload`, the original key, file bytes, filename, project and purpose. Run `mmos-cli file upload-result --idempotency-key KEY` to query the dedicated upload receipt. `mmos-cli operation result --command-id file.upload --idempotency-key KEY` uses the same upload lookup. NOT_OBSERVED does not establish that the upload never executed. An explicit resend must keep the identical request and original key. Never automatically generate a replacement key or retry an upload. A conflict requires reviewing the original request. Connection and idle limits are 15 seconds, with a 120-second total limit.

Successful uploads return a minimal file receipt. Newly uploaded CLI files can become cleanup candidates after 24 hours READY with no business reference. The employee must confirm a specific file in the ERP Session at `/cli/files`. Current project/purpose permissions apply. Background deletion runs only after confirmation, and DELETE_FAILED remains visible. Previously uploaded Web files and historical files are outside this cleanup workflow.


For Session-confirmed operations, run `mmos-cli operation plan --command-id ID --data @payload.json` (exit 10), then `mmos-cli operation get --id UUID`. Review the server-provided impact and confirmation_url in the ERP Session, confirm explicitly, and run `mmos-cli operation execute --id UUID --idempotency-key KEY`. Session confirmation does not prove a human is present. There is no `--yes` bypass. Confirmation only marks the plan confirmed. Execution is a separate explicit request. The default TTL is five minutes and confirmation does not extend it.

Preserve the original command ID, plan ID and idempotency key after `EXECUTION_OUTCOME_UNKNOWN` (exit 6). Query `mmos-cli operation result --command-id ID --idempotency-key KEY` directly, including after the plan is expired or consumed, or after reauthorizing with a replacement grant. NOT_OBSERVED does not prove no execution. Only explicitly resend the original plan/request and key. Never automatically retry or replace the key. Do not save credentials or business payloads in recovery files. Read schema availability, reason_code, Chinese reason and each independent scope. Handle not_enabled without execution. Request necessary scopes explicitly.

## Full-System Multi-Domain Coverage (8 Domains, 729 Commands)

- Discover commands by domain or keyword: `mmos-cli schema --domain <annotation|approval|organization|payroll|hr|integration|iam|audit> --list` or `mmos-cli schema --search KEYWORD`.
- Inspect scopes and presets before pairing: `mmos-cli scopes list [--domain DOMAIN]` and `mmos-cli capabilities [--domain DOMAIN]`.
- Run `mmos-cli doctor` at any time—even before logging in—to inspect active profile, origin, CLI version, distribution (`market` vs `standalone`), OS secure store, server reachability, CLI switch status, and auth status without short-circuiting on `LOGIN_REQUIRED`.
- Distinguish HTTP error root causes using `error.http_status`, `error.response_summary`, and `error.hint`: HTTP `403` `CSRF_REJECTED` / `GATEWAY_REJECTED` indicates gateway/CSRF interception, and HTTP `503` `CLI_UNAVAILABLE` / `SERVICE_UNAVAILABLE` indicates the server CLI switch is disabled or unavailable. Never blindly retry by changing `--scopes` for 403 gateway/CSRF or 503 unavailability errors.
- Single-primary-key `get` subcommands accept `--id` as an alias for their unique required `*_id` parameter (for example `mmos-cli output jobs get --id 854` maps to `--job-id 854`, while explicit `--job-id 854` remains supported). When an unsupported flag is passed, read `UNSUPPORTED_FLAG`'s `hint` for valid flag suggestions (`Did you mean ...?`).
- Standard installation uses MC Work / 沐晨市场 as the single channel; avoid installing both the market package and global npm `@muchenai/mmos-cli` at the same time to prevent PATH shadowing and duplicate skill drift. On Windows, prefer `mmos-cli.cmd` rather than `.ps1` shims so PowerShell's default ExecutionPolicy does not block execution.
- Login supports scope presets (e.g. `--scopes all:read` or `--scopes project:read-all,hr:read-all`) as well as explicit individual scopes.
- **Restricted PII read scopes** (`project:personnel:education-attachment:read`, `part-time-settlement:identity:read`, `hr:bank-account:read`, `hr:onboarding-material:sensitive:read`, `hr:candidate:attachment:read`, `hr:person:attachment:read`) are included in default login and excluded from `all:read` and domain read presets. When using `--scopes`, add them only when needed.
- Built-in shortcuts: `project +brief --id ID`, `work +today`, `output +summary --project-id ID`, `attendance +month --month YYYY-MM`, `operating +dashboard`, `finance +overview`, `customer +brief --id ID`, `hr +person-brief --id ID`, `hr +onboarding-today [--day YYYY-MM-DD]`.
- Exit code `11` denotes an accepted async background job (e.g. company account provisioning, contract/candidate/person-link sync, incentive backfill); poll the matching read/status command rather than retrying blindly.
