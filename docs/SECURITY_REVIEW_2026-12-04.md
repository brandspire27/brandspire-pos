# Brandspire POS security review, 4 December 2026

This review covers the deployed web app and API source. Checks ran with isolated databases, simulated authorization and mock Cashfree responses. It does not certify the native Android APK, merchant settings or account security in hosting dashboards.

| Area | Controls verified or tightened |
|---|---|
| Cashfree subscriptions and installation | The server owns the price and expected currency. The order, exact amount, currency and captured successful payment must agree before activation. The browser return is only a prompt to verify. A provider payment ID cannot fulfil both products. Test payments cannot activate production. Duplicate events and failed writes retain safe retry behavior. |
| Webhooks | Verify the signature against the original body before routing. Raw JSON decimals and Unicode are covered. Invalid signatures and altered bodies are rejected. A failed database write remains eligible for retry. |
| Account and staff access | Firebase verifies tokens and revocation. Server-selected membership controls the shop and role. Owner approval checks verified email and fresh payment evidence under a write lock. Staff credential reset is restricted to dedicated accounts in the authorized shop. |
| POS | HTTP tests check 15 owner-only routes, staff and owner behavior, shop isolation, file access and suspended/expired accounts. Writes require a current subscription. Catalogue price changes require Owner. Staff reductions combine with bill discounts under the Owner's limit. Manual invoice collection records grant no subscription access. |
| HTTP controls | Request quotas use the connection IP or trusted Render ingress identity. Payment and AI routes have their own limits. Responses are non-cacheable and errors avoid logging raw payment payloads or query strings. |
| Dependencies | Patched the transitive production versions and updated the PDF library to jsPDF 4.2.1. Removed the optional server Firestore client, which the Firebase Auth and Turso implementation does not use. The final production lockfile audit reported zero known advisories. |

Existing records remain available to members with valid shop access. Manual platform-admin trials, extensions and recorded cash payments remain authorized and auditable business actions. Payment Gateway does not automatically revoke an activated plan after a later refund or dispute. Review those events in Cashfree and apply the business's access policy.

## Production checks still open

1. Confirm the previously exposed Supabase key was revoked. See [historical finding](SECURITY-REVIEW.md). This review did not retrieve or use the key.
2. Verify current Cashfree merchant access, production webhook settings and a real or already-authorized production payment through activation and settlement. The tests made no charge.
3. Verify admin MFA and review existing administrator accounts. New grants require a verified standalone account.
4. Verify production backup restoration on staging and device/tenant acceptance in the pilot. The web update does not replace the native APK.

Cashfree references: [Webhook signature verification](https://www.cashfree.com/devstudio/preview/pg/tools/webhookVerification), [Get Payments for an Order](https://www.cashfree.com/docs/api-reference/payments/latest/payments/get-payments-for-an-order).
