import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Module, UnauthorizedException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { TursoService } = require('../dist/database/turso.service.js');
const { FirebaseAdminService } = require('../dist/common/firebase-admin.service.js');
const { FirebaseAuthGuard } = require('../dist/common/firebase-auth.guard.js');
const { AdminAuthGuard } = require('../dist/admin/admin-auth.guard.js');
const { AuthService } = require('../dist/auth/auth.service.js');
const { SalesService } = require('../dist/sales/sales.service.js');
const { SalesController, AdminSalesController } = require('../dist/sales/sales.controller.js');
const { SalesPayoutService, SalesPayoutController, SalesPayoutAdminController } = require('../dist/sales/sales-payout.js');
const { SalesTrainingService, SalesTrainingController, SalesTrainingAdminController } = require('../dist/sales/sales-training.js');
const { R2Service } = require('../dist/storage/r2.service.js');

const client = createClient({ url: 'file::memory:' });
const execute = (sql, args = []) => client.execute({ sql, args });
const database = {
  execute,
  async transaction(work) {
    const transaction = await client.transaction('write');
    try {
      const result = await work(transaction);
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback();
      throw error;
    } finally {
      transaction.close();
    }
  }
};
const email = uid => `${uid}@example.test`;
const verified = new Set(['admin', 'partner-b']);
const users = new Set(['admin', 'partner-a', 'partner-b', 'owner-cash', 'owner-online', 'owner-pending', 'owner-mismatch', 'owner-legacy', 'owner-referral', 'owner-correction']);
const firebase = {
  async verifyIdToken(uid) {
    if (!users.has(uid)) throw new UnauthorizedException('Unknown test account');
    return { uid, email: email(uid), email_verified: verified.has(uid) };
  },
  auth: () => ({
    async getUser(uid) {
      assert.ok(users.has(uid));
      return { uid, email: email(uid), emailVerified: verified.has(uid), disabled: false };
    }
  })
};
class SalesTestModule {}
Module({
  controllers: [SalesController, AdminSalesController, SalesPayoutController, SalesPayoutAdminController, SalesTrainingController, SalesTrainingAdminController],
  providers: [
    SalesService, SalesPayoutService, SalesTrainingService, FirebaseAuthGuard, AdminAuthGuard,
    { provide: R2Service, useValue: {} },
    { provide: TursoService, useValue: database },
    { provide: FirebaseAdminService, useValue: firebase }
  ]
})(SalesTestModule);

async function addBusiness(key, method, status, mode = 'sandbox') {
  const uid = `owner-${key}`;
  const amount = method ? 399 : null;
  await execute(`INSERT INTO owner_applications(id, auth_user_id, email, owner_name, business_name, phone,
    terms_version, terms_accepted_at, status, installation_payment_method, installation_amount)
    VALUES (?, ?, ?, ?, ?, '9876500000', 'test', '2026-12-05', 'APPROVED', ?, ?)`,
  [key, uid, email(uid), `Owner ${key}`, key, method, amount]);
  await execute(`INSERT INTO organizations(id, name, slug, owner_user_id, status) VALUES (?, ?, ?, ?, 'ACTIVE')`, [key, key, key, uid]);
  await execute(`INSERT INTO organization_members(id, organization_id, user_id, role) VALUES (?, ?, ?, 'OWNER')`, [key, key, uid]);
  if (method === 'CASH_ON_INSTALLATION') {
    await execute(`INSERT INTO installation_checkout_sessions(id, application_id, provider, amount, status, collected_at, collected_by)
      VALUES (?, ?, ?, ?, ?, '2026-12-05', 'admin')`, [key, key, method, amount, status]);
  } else if (method === 'CASHFREE') {
    await execute(`INSERT INTO installation_checkout_sessions(id, application_id, provider, amount, status, provider_order_id,
        provider_payment_id, paid_at, metadata) VALUES (?, ?, 'CASHFREE_PG', ?, ?, ?, ?, '2026-12-05', ?)`,
    [key, key, amount, status, `order-${key}`, `payment-${key}`, JSON.stringify({ mode })]);
  }
}

async function finishCashInstallation(applicationId, uid, orgId, businessName) {
  await execute("UPDATE owner_applications SET status = 'APPROVED' WHERE id = ?", [applicationId]);
  await execute(`UPDATE installation_checkout_sessions SET status = 'COLLECTED', collected_at = '2026-12-05', collected_by = 'admin'
    WHERE application_id = ?`, [applicationId]);
  await execute(`INSERT INTO organizations(id, name, slug, owner_user_id, status)
    VALUES (?, ?, ?, ?, 'ACTIVE')`, [orgId, businessName, orgId, uid]);
  await execute(`INSERT INTO organization_members(id, organization_id, user_id, role)
    VALUES (?, ?, ?, 'OWNER')`, [orgId, orgId, uid]);
}

let app;
try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  for (const uid of users) {
    if (uid.startsWith('partner-')) continue;
    await execute('INSERT INTO user_profiles(firebase_uid, email) VALUES (?, ?)', [uid, email(uid)]);
  }
  await execute("INSERT INTO platform_admins(user_id) VALUES ('admin')");
  await addBusiness('cash', 'CASH_ON_INSTALLATION', 'COLLECTED');
  await addBusiness('online', 'CASHFREE', 'PAID');
  await addBusiness('pending', 'CASHFREE', 'CREATED');
  await addBusiness('mismatch', 'CASHFREE', 'PAID', 'production');
  await addBusiness('legacy', null, null);

  app = await NestFactory.create(SalesTestModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api';
  async function call(path, uid, method = 'GET', data) {
    const headers = uid ? { authorization: 'Bearer ' + uid } : {};
    if (data !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(data) });
    return { status: response.status, body: await response.json() };
  }

  const application = { name: 'Example Seller', phone: '9876500001' };
  assert.equal((await call('/sales/me')).status, 401);
  assert.equal((await call('/sales/application', 'admin', 'POST', application)).status, 409);
  assert.equal((await call('/sales/application', 'owner-cash', 'POST', application)).status, 409);
  const applied = await call('/sales/application', 'partner-a', 'POST', application);
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  const partnerId = applied.body.data.id;
  const partnerCode = applied.body.data.partnerCode;
  assert.match(partnerCode, /^SP-[\dA-F]{16}$/);
  assert.equal(applied.body.data.status, 'PENDING');
  assert.equal((await call('/sales/application', 'partner-a', 'POST', application)).body.data.id, partnerId);
  const auth = new AuthService(database);
  assert.deepEqual(await auth.postLoginRoute('partner-a'), { route: '/sales' });
  assert.deepEqual(await auth.postLoginRoute('owner-cash'), { route: '/owner' });
  assert.deepEqual(await auth.postLoginRoute('admin'), { route: '/admin' });
  await assert.rejects(auth.submitOwnerApplication({ firebaseUid: 'partner-a', firebaseEmail: email('partner-a') }, {
    ownerName: 'Example Seller', businessName: 'Test shop', phone: application.phone, state: 'Delhi', address: 'Test address',
    preferredLanguage: 'en', installationPackageCode: 'SCH_58MM', installationPaymentMethod: 'CASH_ON_INSTALLATION',
    termsVersion: 'test', termsAccepted: true
  }), error => error.getStatus?.() === 409);
  assert.equal((await call('/admin/sales/partners', 'partner-a')).status, 401);
  assert.equal((await call('/sales/dashboard', 'partner-a')).status, 403);
  assert.equal((await call('/sales/payout', 'partner-a')).status, 403);
  assert.equal((await call('/sales/training', 'partner-a')).status, 403);
  assert.equal((await call('/admin/sales/training')).status, 401);
  assert.equal((await call(`/admin/sales/partners/${partnerId}/payout`)).status, 401);
  assert.equal((await call(`/admin/sales/partners/${partnerId}/payout`, 'partner-a')).status, 401);
  const approve = uid => call(`/admin/sales/partners/${uid}`, 'admin', 'PATCH', { status: 'APPROVED' });
  assert.equal((await approve(partnerId)).status, 400);
  verified.add('partner-a');
  assert.equal((await call('/sales/dashboard', 'partner-a')).status, 403);
  assert.equal((await approve(partnerId)).body.data.status, 'APPROVED');
  const referralApplication = { ...application, phone: '9876500002', referralCode: partnerCode.toLowerCase() };
  assert.equal((await call('/sales/application', 'partner-b', 'POST', { ...referralApplication, referralCode: 'SP-0000000000000000' })).status, 400);
  assert.equal((await call('/sales/application', 'partner-b', 'POST', { ...referralApplication, phone: application.phone })).status, 400);
  const second = await call('/sales/application', 'partner-b', 'POST', referralApplication);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const secondId = second.body.data.id;
  const secondCode = second.body.data.partnerCode;
  assert.match(secondCode, /^SP-[\dA-F]{16}$/);
  assert.notEqual(secondCode, partnerCode);
  const adminDirectory = await call('/admin/sales/partners?search=partner-b%40example.test', 'admin');
  assert.equal(adminDirectory.status, 200);
  assert.equal(adminDirectory.body.data.length, 1);
  const applicant = adminDirectory.body.data[0];
  assert.equal(applicant.id, secondId);
  assert.equal(applicant.status, 'PENDING');
  assert.equal(applicant.referredByPartnerId, partnerId);
  assert.equal(applicant.referredByPartnerName, application.name);
  assert.equal(applicant.referredByPartnerCode, partnerCode);
  const directApplicant = (await call('/admin/sales/partners?search=partner-a%40example.test', 'admin')).body.data[0];
  assert.equal(directApplicant.referredByPartnerId, null);
  assert.equal(directApplicant.referredByPartnerName, null);
  assert.equal(directApplicant.referredByPartnerCode, null);
  const ownProfile = (await call('/sales/me', 'partner-b')).body.data;
  assert.equal(Object.hasOwn(ownProfile, 'referredByPartnerName'), false);
  assert.equal(Object.hasOwn(ownProfile, 'referredByPartnerCode'), false);
  assert.equal((await call('/sales/application', 'partner-b', 'POST', referralApplication)).body.data.id, secondId);
  assert.equal((await call('/sales/application', 'partner-b', 'POST', { ...referralApplication, referralCode: secondCode })).status, 409);
  assert.equal((await approve(secondId)).status, 200);

  const shopApplication = {
    ownerName: 'Referral Owner', businessName: 'Referral Test Shop', phone: '9876500099', state: 'Delhi', address: 'Test address',
    preferredLanguage: 'en', installationPackageCode: 'SCH_58MM', installationPaymentMethod: 'CASH_ON_INSTALLATION',
    termsVersion: 'test', termsAccepted: true, installerCode: secondCode.toLowerCase()
  };
  const shopRequest = { firebaseUid: 'owner-referral', firebaseEmail: email('owner-referral') };
  await assert.rejects(auth.submitOwnerApplication(shopRequest, { ...shopApplication, installerCode: 'SP-0000000000000000' }),
    error => error.getStatus?.() === 400);
  const { applicationId: shopApplicationId } = await auth.submitOwnerApplication(shopRequest, shopApplication);
  assert.equal((await auth.ownerApplication('owner-referral')).installer_code, secondCode);
  assert.equal((await auth.submitOwnerApplication(shopRequest, shopApplication)).applicationId, shopApplicationId);
  await assert.rejects(auth.submitOwnerApplication(shopRequest, { ...shopApplication, installerCode: partnerCode }),
    error => error.getStatus?.() === 409);

  await execute(`INSERT INTO sales_training(id, title, object_key, duration_seconds, required, published, created_by)
    VALUES ('training', 'Required fixture', 'fixture.mp4', 5, 1, 1, 'admin')`);
  const add = (organizationId, selectedPartner = partnerId, installerOverrideReason) => call('/admin/sales/installations', 'admin', 'POST', {
    partnerId: selectedPartner, organizationId, commissionPaise: 12345, reference: 'Fixture paper receipt', installerOverrideReason
  });
  assert.equal((await add('cash')).status, 400);
  await execute("INSERT INTO sales_training_completion(partner_id, training_id) VALUES (?, 'training'), (?, 'training')", [partnerId, secondId]);
  const eligibilityResult = await call('/admin/sales/organizations', 'admin');
  assert.equal(eligibilityResult.status, 200, JSON.stringify(eligibilityResult.body));
  const eligibility = Object.fromEntries(eligibilityResult.body.data.map(row => [row.id, row.eligibility]));
  assert.deepEqual(eligibility, { cash: 'PAID', legacy: 'LEGACY_REVIEW', online: 'PAID', mismatch: 'PAYMENT_PENDING', pending: 'PAYMENT_PENDING' });
  assert.equal((await add('pending')).status, 400);
  assert.equal((await add('mismatch')).status, 400);
  assert.equal((await call('/sales/dashboard', 'partner-a')).body.data.summary.referralEarnedPaise, 0);
  const installation = await add('cash');
  assert.equal(installation.status, 201, JSON.stringify(installation.body));
  assert.equal(installation.body.data.ownerEmail, email('owner-cash'));
  assert.equal((await add('cash')).body.data.id, installation.body.data.id);
  assert.equal((await add('cash', secondId)).status, 409);
  await execute(`INSERT INTO organizations(id, name, slug, owner_user_id, status)
    VALUES ('same-checkout', 'Unverified second shop', 'same-checkout', 'owner-cash', 'ACTIVE')`);
  await execute(`INSERT INTO organization_members(id, organization_id, user_id, role)
    VALUES ('same-checkout', 'same-checkout', 'owner-cash', 'OWNER')`);
  assert.equal((await add('same-checkout', secondId)).status, 400);
  assert.equal((await add('online', secondId)).status, 201);
  assert.equal((await add('online', secondId)).status, 201);
  assert.equal((await add('legacy')).status, 201);
  await finishCashInstallation(shopApplicationId, 'owner-referral', 'referral', 'Referral Test Shop');
  const claimed = (await call('/admin/sales/organizations?search=Referral', 'admin')).body.data[0];
  assert.equal(claimed.installerPartnerId, secondId);
  assert.equal(claimed.installerCode, secondCode);
  assert.equal((await add('referral')).status, 409);
  const secondInstallation = await add('referral', secondId);
  assert.equal(secondInstallation.status, 201, JSON.stringify(secondInstallation.body));
  const dashboard = (await call('/sales/dashboard', 'partner-a')).body.data;
  assert.deepEqual(dashboard.summary, {
    installations: 2, earnedPaise: 34690, paidPaise: 0, balancePaise: 34690, referralEarnedPaise: 10000, referralPaidPaise: 0
  });
  assert.deepEqual(dashboard.installations.map(row => row.organizationId).sort(), ['cash', 'legacy']);
  assert.ok(dashboard.installations.every(row => !('ownerEmail' in row) && !('ownerPhone' in row)));
  assert.equal(dashboard.referralRewards.length, 1);
  assert.equal(dashboard.referralRewards[0].amountPaise, 10000);
  assert.equal((await call('/sales/dashboard', 'partner-b')).body.data.referralRewards.length, 0);
  const adminRows = (await call('/admin/sales/installations', 'admin')).body.data;
  assert.equal(adminRows.length, 4);
  assert.ok(adminRows.every(row => row.ownerName && row.ownerEmail && row.ownerPhone && row.partnerId));
  process.env.SALES_PAYOUT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  assert.equal((await call('/sales/payout', 'partner-a', 'PUT', { method: 'UPI', upiId: 'fixture@payments' })).status, 400);
  assert.equal((await call('/sales/payout', 'partner-a', 'PUT', {
    method: 'UPI', upiId: 'fixture@payments', accountName: 'Fixture Account Holder', mobileNumber: '9876500099'
  })).status, 200);
  const payoutView = (await call(`/admin/sales/partners/${partnerId}/payout`, 'admin')).body.data;
  assert.equal(payoutView.referralRewards[0].id, dashboard.referralRewards[0].id);
  const referralPayout = { partnerId, rewardIds: [payoutView.referralRewards[0].id], destinationVersion: payoutView.version, reference: 'TEST-REFERRAL-PAID' };
  const recorded = await call('/admin/sales/payouts', 'admin', 'POST', referralPayout);
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  assert.equal(recorded.body.data.amountPaise, 10000);
  assert.equal((await call('/admin/sales/payouts', 'admin', 'POST', referralPayout)).body.data.id, recorded.body.data.id);
  assert.equal((await call('/admin/sales/payouts', 'admin', 'POST', { ...referralPayout, reference: 'TEST-REFERRAL-AGAIN' })).status, 409);
  const paidSummary = (await call('/sales/dashboard', 'partner-a')).body.data.summary;
  assert.equal(paidSummary.referralPaidPaise, 10000);
  assert.equal(paidSummary.balancePaise, 24690);
  const correctionUid = 'owner-correction';
  const { applicationId: correctionApplicationId } = await auth.submitOwnerApplication({ firebaseUid: correctionUid, firebaseEmail: email(correctionUid) },
    { ...shopApplication, businessName: 'Correction Test Shop', installerCode: partnerCode });
  await finishCashInstallation(correctionApplicationId, correctionUid, 'correction', 'Correction Test Shop');
  assert.equal((await add('correction', secondId)).status, 409);
  assert.equal((await add('correction', partnerId, 'An override is unnecessary')).status, 400);
  const reason = 'Owner confirmed the second partner installed the shop.';
  const correction = await add('correction', secondId, reason);
  assert.equal(correction.status, 201, JSON.stringify(correction.body));
  assert.equal(correction.body.data.installerOverrideReason, reason);
  assert.equal((await add('correction', secondId, reason)).body.data.id, correction.body.data.id);
  assert.equal((await add('correction', secondId, 'A different correction should fail.')).status, 409);
  assert.equal((await auth.ownerApplication(correctionUid)).installer_code, partnerCode);
  const audit = (await execute("SELECT summary FROM audit_logs WHERE action = 'SALES_INSTALLATION_VERIFIED' AND entity_id = ?", [correction.body.data.id])).rows[0];
  assert.equal(JSON.parse(audit.summary).claimedInstallerPartnerId, partnerId);
  assert.equal(JSON.parse(audit.summary).installerOverrideReason, reason);
  assert.equal((await call('/sales/dashboard', 'partner-a')).body.data.referralRewards.length, 1);
  const review = await call(`/admin/sales/partners/${partnerId}`, 'admin', 'PATCH', { status: 'SUSPENDED' });
  assert.equal(review.status, 200);
  assert.equal((await call('/sales/dashboard', 'partner-a')).status, 403);
  assert.equal((await call('/sales/me', 'partner-a')).body.data.status, 'SUSPENDED');
  assert.equal((await execute("SELECT count(*) AS count FROM audit_logs WHERE action = 'SALES_INSTALLATION_VERIFIED'")).rows[0].count, 5);
  console.log('Sales core smoke passed (approval, installer code, audited corrections, first-install reward and payout replay).');
} finally {
  delete process.env.SALES_PAYOUT_ENCRYPTION_KEY;
  await app?.close();
  client.close();
}
