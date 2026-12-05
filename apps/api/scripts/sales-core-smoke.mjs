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
const users = new Set(['admin', 'partner-a', 'partner-b', 'owner-cash', 'owner-online', 'owner-pending', 'owner-mismatch', 'owner-legacy']);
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
  const second = await call('/sales/application', 'partner-b', 'POST', application);
  const secondId = second.body.data.id;
  assert.equal((await approve(secondId)).status, 200);

  await execute(`INSERT INTO sales_training(id, title, object_key, duration_seconds, required, published, created_by)
    VALUES ('training', 'Required fixture', 'fixture.mp4', 5, 1, 1, 'admin')`);
  const add = (organizationId, selectedPartner = partnerId) => call('/admin/sales/installations', 'admin', 'POST', {
    partnerId: selectedPartner, organizationId, commissionPaise: 12345, reference: 'Fixture paper receipt'
  });
  assert.equal((await add('cash')).status, 400);
  await execute("INSERT INTO sales_training_completion(partner_id, training_id) VALUES (?, 'training'), (?, 'training')", [partnerId, secondId]);
  const eligibilityResult = await call('/admin/sales/organizations', 'admin');
  assert.equal(eligibilityResult.status, 200, JSON.stringify(eligibilityResult.body));
  const eligibility = Object.fromEntries(eligibilityResult.body.data.map(row => [row.id, row.eligibility]));
  assert.deepEqual(eligibility, { cash: 'PAID', legacy: 'LEGACY_REVIEW', online: 'PAID', mismatch: 'PAYMENT_PENDING', pending: 'PAYMENT_PENDING' });
  assert.equal((await add('pending')).status, 400);
  assert.equal((await add('mismatch')).status, 400);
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
  assert.equal((await add('legacy')).status, 201);
  const dashboard = (await call('/sales/dashboard', 'partner-a')).body.data;
  assert.deepEqual(dashboard.summary, { installations: 2, earnedPaise: 24690, paidPaise: 0, balancePaise: 24690 });
  assert.deepEqual(dashboard.installations.map(row => row.organizationId).sort(), ['cash', 'legacy']);
  assert.ok(dashboard.installations.every(row => !('ownerEmail' in row) && !('ownerPhone' in row)));
  const adminRows = (await call('/admin/sales/installations', 'admin')).body.data;
  assert.equal(adminRows.length, 3);
  assert.ok(adminRows.every(row => row.ownerName && row.ownerEmail && row.ownerPhone && row.partnerId));
  const review = await call(`/admin/sales/partners/${partnerId}`, 'admin', 'PATCH', { status: 'SUSPENDED' });
  assert.equal(review.status, 200);
  assert.equal((await call('/sales/dashboard', 'partner-a')).status, 403);
  assert.equal((await call('/sales/me', 'partner-a')).body.data.status, 'SUSPENDED');
  assert.equal((await execute("SELECT count(*) AS count FROM audit_logs WHERE action = 'SALES_INSTALLATION_VERIFIED'")).rows[0].count, 3);
  console.log('Sales core smoke test passed (signup, approval, installation evidence, earnings and partner isolation).');
} finally {
  await app?.close();
  client.close();
}
