import assert from 'node:assert/strict';
import { installationsCsv, parseCommission, partnersCsv } from '../app/admin/sales/sales-model.ts';

assert.equal(parseCommission(' 251.10 '), 25_110);
assert.equal(parseCommission('0.01'), 1);
assert.equal(parseCommission('1000000.00'), 100_000_000);
for (const invalid of ['0', '-5', '1.234', '1e3', '1000000.01', '']) {
  assert.equal(parseCommission(invalid), null);
}

const partner = {
  name: ' ="formula"',
  email: 'sales@example.test',
  phone: '+919000000001',
  status: 'APPROVED',
  trainingComplete: true,
  installations: 1,
  earnedPaise: 25_110,
  paidPaise: 0,
  balancePaise: 25_110,
  partnerCode: 'SP-1234ABCDEF901234',
  referralEarnedPaise: 10_000,
  referralPaidPaise: 0,
  createdAt: '2026-12-05T00:00:00Z',
  note: 'PRIVATE-REVIEW-NOTE',
  details: { accountNumber: 'PRIVATE-ACCOUNT' }
};
const partners = partnersCsv([partner]);
assert.ok(partners.startsWith('\uFEFF"Partner"'));
assert.ok(partners.includes(`"' =""formula""","sales@example.test","'+919000000001","APPROVED","Up to date",1,251.1,0,251.1`));
assert.ok(partners.includes('"SP-1234ABCDEF901234",100,0'));
assert.doesNotMatch(partners, /PRIVATE-/);

const installation = {
  businessName: 'राजू, "दुकान"',
  ownerName: '\t@formula',
  ownerEmail: null,
  ownerPhone: '-123',
  partnerName: 'Sales partner',
  installedAt: '2026-12-05T00:00:00Z',
  commissionPaise: 101,
  paidAt: null,
  reference: 'PRIVATE-INSTALLATION-REFERENCE',
  payout: 'PRIVATE-TRANSFER-REFERENCE'
};
const rows = installationsCsv([installation, { ...installation, paidAt: '2026-12-06T00:00:00Z' }]);
assert.ok(rows.includes(`"राजू, ""दुकान""","'\t@formula","","'-123"`));
assert.ok(rows.includes(',1.01,"Unpaid",""'));
assert.ok(rows.includes(',1.01,"Paid","2026-12-06T00:00:00Z"'));
assert.doesNotMatch(rows, /PRIVATE-/);
console.log('Sales export checks passed: exact paise, Unicode, formula escaping, paid status, and exclusion of private payout details.');
