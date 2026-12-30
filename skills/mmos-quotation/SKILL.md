---
name: mmos-quotation
description: Read MMOS quotations and their current context.
---

Use quotation list/get/context. Context takes --project-id. Preserve project_type, source_type, source_application_id, versions, currency and monetary strings. Domain can_* capabilities describe a current snapshot. effective_actions is intersected with delegated scopes. M2 writes require explicitly granted write or submit scopes. Do not infer permission to create, submit or review from displayed capabilities.

Inspect parameters via `mmos-cli schema --search quotation --list` and `mmos-cli schema ID`, and follow `mmos-shared` for login scopes, bounded pagination (exit 12), explicit idempotency keys, and Session confirmation rules.

M2 supports quotation create/update/submit for ordinary projects. Create produces a draft on workflow v2. Use decimal strings for money. The outer key must equal the domain idempotency_key wherever the manifest declares identity mapping.

For a supplemental quotation after manual project closure, check `quotation.context` for eligibility and pass its `source.manual_closure_id` to `quotation create --manual-closure-id ID`.
