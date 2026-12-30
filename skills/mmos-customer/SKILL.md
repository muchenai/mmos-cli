---
name: mmos-customer
description: Manage MMOS customers, billing companies, contacts, and customer visit records.
---

Use `mmos-cli schema --domain customer --list` to inspect all Customer CRM commands. Use `mmos-cli customer +brief --id ID` for a partial-resilient overview combining customer details, companies, contacts, and associated projects.

## Workflows & Permissions

1. **Summary vs full customer data**:
   - PM/PMO without full customer billing access can read `customer.summary-fields` (`customer:summary:read`) and `customer-company.options` (`customer-company:read`).
   - Full financial fields (`taxpayer_id`, `payment_terms_days`, `invoice_project_name`, `tax_classification_code`) respect live `field_access`; masked or hidden fields remain masked or `null`.
   - Use `customer-visit list --customer-id ID` and `customer-visit contact-options --customer-id ID --company-id ID` with `customer-visit:read`. Both support `--page-all`. For `customer-contact.visits.create`, match the required `contact_id` to the selected customer and company.
2. **Ordinary writes (with explicit `--idempotency-key`)**:
   - Customers: `customer.create`, `customer.update`, `customer.sync.retry`.
   - Companies: `customer-company.create`, `customer-company.sync.retry`.
   - Contacts & visits: `customer-contact.create/update`, `customer-contact.visits.create`, `customer-visit.update`.
3. **High-risk Session-confirmed operations**:
   - `customer.delete`, `customer-company.update` (changing taxpayer/billing identity or irreversibly deactivating a company), and `customer-company.delete` require `operation plan` -> verify `CONFIRMED` -> `operation execute`.
   - Always pass the exact `version` from a fresh read; stale versions return 409 conflict.
