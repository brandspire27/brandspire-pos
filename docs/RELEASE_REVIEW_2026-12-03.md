# Brandspire POS release review — 3 December 2026

## Decision

Deploy the tested reliability and printer-setup update as a release candidate. Do **not** describe this as a guarantee that every shop, phone, printer or failure condition is supported. Broad public-release sign-off remains pending the operational acceptance checks below.

The user confirmed on 3 December that revocation of the historical exposed Supabase secret is **not confirmed**. This review neither exposed that value nor tested it. Follow SECURITY-REVIEW.md to revoke it at the source and verify the result before broader release.

## Changes in this candidate

| Area | Finding and correction |
|---|---|
| Billing retries | An edited cart could receive a new invoice reference after a lost save response. The original request and reference now remain durable; an explicit retry resends that request. Unconfirmed bills cannot become a second sale by changing details. A definite first-attempt validation rejection permits correction; an earlier uncertain outcome remains protected. |
| Recovery | Invalid stored quantities, prices and tax are rejected before restoring the bill. Edited per-item prices retain their precision checks. Cross-tab draft writes remain guarded. |
| Concurrent checkout | Product details, billing settings and customer identity/tax state are rechecked inside the write transaction. Concurrent changes reject atomically. Concurrent inline customers sharing a phone cannot silently create two customers through checkout. |
| Printer selection | Device-level system/SC03h choice and 58mm/80mm/A4 paper preference persist. New devices default to system printing; a previously paired SC03h retains its direct option. |
| Printer setup | `/printer-test` provides system printing/PDF and SC03h options, test-only receipt, speed selection and English/Hindi/Hinglish guidance. Links are available from checkout, invoice and owner settings. No sale, payment or stock change is made by this page. |
| Print layout | Invalid `58mm auto` / `80mm auto` CSS page-size declarations replaced with driver-selected roll paper. Receipt width remains 52/72mm. Users must select matching driver paper, 100% scale and disable browser headers/footers. Long names wrap; totals and receipt rows avoid page breaks where possible. |
| Print controls | Unsupported direct Bluetooth controls are hidden on invoice pages. The unused automatic-copy setting is replaced with setup guidance; copies are selected in the OS print dialog, direct SC03 sends one receipt per action. |
| PDF characters | Built-in PDF fonts cannot shape Indian scripts. Non-ASCII invoice text now uses the browser A4 Print / Save as PDF path, avoiding corrupt downloaded names. This requires the print dialog; direct file sharing for these invoices remains limited. |
| Repeatable checks | `npm test` runs explicit isolated suites instead of placeholder success. API builds before tests; missing suites/failures return nonzero. The webhook HTTP fixture now covers installation-payment routing as well as signature verification. |

## Verification performed

- Web: **16 isolated suites passed**, including both legacy offline-store upgrades, draft recovery, price edits, voice review, photo batches, barcode matching, language dictionaries, authentication error privacy, printer preference persistence, SC03 framing/transport/reconnect, one-shot print intent and invoice totals.
- API: **16 isolated suites passed**, including migrations, billing, concurrent price/customer/policy changes, mutations/refunds/ledger, entitlement, editable prices, service charge/GST, AI configuration/drafts, missing products, photo batches, business insights, Cashfree order reconciliation, signed HTTP webhooks, installation payments and a local backup/restore drill.
- Next.js static build: **38 pages exported**. API Nest build passed.
- Browser: printer setup selection persists after reload; English/Hinglish/Hindi copy changes; 390px viewport has no horizontal overflow; SC03-specific speed controls switch correctly; login shows the actual brand logo. No browser console errors observed in these public pages.
- Tests used in-memory/isolated data and mocked external providers. **No real payment, live sale or stock mutation was made.** These results are not a physical-device or production-load certification.
- The user previously confirmed successful paper output on SC03h-C6DC. This audit did **not** reprint on that hardware or establish compatibility with other models.

## Printer compatibility

| Printer / platform | Available path | What must still be verified |
|---|---|---|
| SC03h-C6DC on compatible Windows/Android browser | Direct BLE raster printing using existing SC03 protocol | This release's real-paper output, reconnect after sleep, low battery, paper-out, long and Hindi receipts |
| USB / network / Bluetooth printer exposed by Windows | Install its official driver, then system print; 58mm/80mm/A4 layouts | Exact model, driver, paper, margins and speed |
| Android system print service | Installed compatible print service or maker app, subject to browser support | Exact phone, Android version, service and printer |
| iPhone / iPad | Compatible AirPrint printer or maker's supported app; PDF fallback | Exact model and app workflow; arbitrary Bluetooth models are not direct web printers |
| Other proprietary BLE / ESC-POS models | System driver/app if supported; otherwise a model-specific adapter is needed | Protocol/SDK and physical acceptance before advertising support |

Paper width alone does not establish protocol compatibility. Successful byte transmission does not prove that paper printed. A print failure never authorizes creating another invoice; reprint the saved invoice after checking the paper.

Primary references: [Web Bluetooth availability](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API), [Windows printer installation](https://support.microsoft.com/en-us/windows/hardware/printer/add-or-install-a-printer-in-windows), [Android printing](https://support.google.com/pixelphone/answer/3473588), [Apple AirPrint](https://support.apple.com/en-gb/109349), [CSS page size](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/%40page/size).

## Remaining release gates, in priority order

1. **Security:** revoke/rotate the historical Supabase secret and record confirmation; check current deployment access separately. User confirmation is currently unavailable.
2. **Production recovery:** verify Turso backup retention and restore a production-format backup into a separate staging database. The local closed-database restore passed; it does not prove hosted disaster recovery.
3. **Payments:** accept one controlled production payment, verify automatic access activation, payment record, webhook recovery and later settlement/refund handling. This audit made no charge. The user previously reported successful webhook testing, which does not establish settlement.
4. **Real devices and printers:** Android + iPhone offline launch/restart/reconnect and the actual shop printer matrix. Verify no lost/duplicate bill, no double stock deduction, successful manual/AI Save Only and Save & Print, receipt contents and recovery after a printer interruption.
5. **Pilot and operations:** independent tenant/role acceptance, concurrent/slow-network load, support ownership/alerts, rollback drill and a controlled 3–5 shop pilot with daily reconciliation before broad advertising.

Unrelated local Android/split-tender changes were preserved and are not included in this audited web/API release. An older native APK is not certified by web deployment; its packaged version and physical install/update need separate acceptance. Offline bills currently use local cash/credit queuing; new customers and online payments need a connection. Offline voice availability depends on the platform. AI and public barcode lookup can fail or be ambiguous and require review/manual fallback.

## Deployment and rollback

- Web: https://bsp-pos.web.app
- Setup test: https://bsp-pos.web.app/printer-test
- API readiness: https://brandspire-pos-api.onrender.com/api/health/ready
- API release capability `concurrentInvoiceValidation: true` identifies this backend correction when deployed.
- Previous production Git base: `bb8561d4585284f999810e9c21b75523ab78a6b5`.
- No database migration is introduced by this candidate. If rollback is required, redeploy the previous API commit and Firebase Hosting version. Preserve local pending bill data; never clear browser storage as a routine rollback step.
