import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Module, UnauthorizedException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AuthService } = require('../dist/auth/auth.service.js');
const { AdminService } = require('../dist/admin/admin.service.js');
const { AdminAuthGuard } = require('../dist/admin/admin-auth.guard.js');
const { OwnerAuthGuard } = require('../dist/owner/owner-auth.guard.js');
const { FirebaseAdminService } = require('../dist/common/firebase-admin.service.js');
const { isActiveSubscription } = require('../dist/common/subscription-access.js');
const { TursoService } = require('../dist/database/turso.service.js');
const { OwnerReferralService } = require('../dist/owner-referrals/owner-referrals.service.js');
const { OwnerReferralsController, AdminOwnerReferralsController } = require('../dist/owner-referrals/owner-referrals.controller.js');

const accounts = ['admin', 'owner', 'other-owner', 'staff', 'invitee-cash', 'invitee-online', 'invitee-paused', 'invitee-expired', 'invitee-recurring', 'ordinary'];
const email = uid => `${uid}@example.test`;
const client = createClient({ url: 'file::memory:' });
const execute = (sql, args = []) => client.execute({ sql, args });
let writeQueue = Promise.resolve();
const database = {
  execute,
  transaction(work) {
    const result = writeQueue.then(async () => {
      const tx = await client.transaction('write');
      try {
        const value = await work(tx);
        await tx.commit();
        return value;
      } catch (error) {
        await tx.rollback();
        throw error;
      } finally {
        tx.close();
      }
    });
    writeQueue = result.catch(() => {});
    return result;
  }
};

const firebase = {
  async verifyIdToken(uid) {
    if (!accounts.includes(uid)) throw new UnauthorizedException('Unknown fixture account');
    return { uid, email: email(uid), email_verified: true };
  }
};

class TestModule {}
Module({
  controllers: [OwnerReferralsController, AdminOwnerReferralsController],
  providers: [
    OwnerReferralService, OwnerAuthGuard, AdminAuthGuard,
    { provide: TursoService, useValue: database },
    { provide: FirebaseAdminService, useValue: firebase }
  ]
})(TestModule);

function applicant(uid, ownerReferralCode, paymentMethod = 'CASH_ON_INSTALLATION') {
  return {
    ownerName: `Owner ${uid}`, businessName: `Test shop ${uid}`, phone: `98765432${String(accounts.indexOf(uid)).padStart(2, '0')}`,
    state: 'Delhi', address: 'Fixture address', preferredLanguage: 'en', installationPackageCode: 'SCH_58MM',
    installationPaymentMethod: paymentMethod, termsVersion: 'test', termsAccepted: true,
    ...(ownerReferralCode ? { ownerReferralCode } : {})
  };
}
const ownerRequest = uid => ({ firebaseUid: uid, firebaseEmail: email(uid) });
const assertStatus = code => error => error.getStatus?.() === code;
const auth = new AuthService(database);

async function createShop(organizationId, uid) {
  await execute("INSERT INTO organizations(id, name, slug, status, owner_user_id) VALUES (?, ?, ?, 'ACTIVE', ?)",
    [organizationId, `Shop ${uid}`, organizationId, uid]);
  await execute("INSERT INTO organization_members(id, organization_id, user_id, role) VALUES (?, ?, ?, 'OWNER')",
    [`membership-${organizationId}`, organizationId, uid]);
}

async function signup(uid, code, paymentMethod) {
  return auth.submitOwnerApplication(ownerRequest(uid), applicant(uid, code, paymentMethod));
}

async function approveShop(applicationId, organizationId, uid) {
  await execute("UPDATE owner_applications SET status = 'APPROVED', reviewed_by = 'admin', reviewed_at = '2026-12-05T10:00:00.000Z' WHERE id = ?", [applicationId]);
  await createShop(organizationId, uid);
}

async function collect(applicationId) {
  await execute(`UPDATE installation_checkout_sessions SET status = 'COLLECTED', collected_at = '2026-12-05T10:00:00.000Z', collected_by = 'admin'
    WHERE application_id = ? AND provider = 'CASH_ON_INSTALLATION'`, [applicationId]);
}

const completionBody = { installationComplete: true };
const completedAt = '2026-12-05T10:00:00.000Z';
const startingEnd = '2099-01-31T08:30:00.000Z';
const readEndsAt = async org => (await execute('SELECT ends_at FROM subscriptions WHERE organization_id = ? ORDER BY created_at DESC LIMIT 1', [org])).rows[0].ends_at;
const getReferralId = async applicationId => (await execute('SELECT id FROM owner_referrals WHERE application_id = ?', [applicationId])).rows[0].id;
let app;

try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  for (const uid of accounts) await execute('INSERT INTO user_profiles(firebase_uid,email) VALUES (?,?)', [uid, email(uid)]);
  await execute("INSERT INTO platform_admins(user_id) VALUES ('admin')");
  await createShop('inviter-shop', 'owner');
  await createShop('another-shop', 'other-owner');
  await execute("INSERT INTO organization_members(id, organization_id, user_id, role) VALUES ('staff-id', 'inviter-shop', 'staff', 'STAFF')");
  await execute(`INSERT INTO subscriptions(id, organization_id, status, starts_at, ends_at, provider, provider_status, last_payment_at)
    VALUES ('inviter-subscription', 'inviter-shop', 'ACTIVE', ?, ?, 'CASHFREE_PG', 'PAID', ?)`,
  ['2025-12-05T10:00:00.000Z', startingEnd, completedAt]);

  app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api';
  async function call(path, uid, method = 'GET', body) {
    const headers = uid ? { authorization: 'Bearer ' + uid } : {};
    if (body) headers['content-type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  const complete = (id, body = completionBody, uid = 'admin') => call(`/admin/owner-referrals/${id}/complete`, uid, 'POST', body);

  assert.equal((await call('/owner/referrals')).status, 401);
  assert.equal((await call('/owner/referrals', 'staff')).status, 401);
  assert.equal((await call('/admin/owner-referrals', 'owner')).status, 401);
  const first = await call('/owner/referrals', 'owner');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const code = first.body.data.code;
  assert.match(code, /^OWN-[0-9A-F]{12}$/);
  assert.equal((await call('/owner/referrals', 'owner')).body.data.code, code);
  const otherCode = (await call('/owner/referrals', 'other-owner')).body.data.code;
  assert.notEqual(otherCode, code);

  await assert.rejects(signup('invitee-cash', 'OWN-000000000000'), assertStatus(400));
  const { applicationId: cashApplication } = await signup('invitee-cash', code.toLowerCase());
  assert.equal((await signup('invitee-cash', code)).applicationId, cashApplication);
  await assert.rejects(signup('invitee-cash', otherCode), assertStatus(409));
  const { applicationId: ordinary } = await signup('ordinary');
  assert.equal((await execute('SELECT id FROM owner_referrals WHERE application_id = ?', [ordinary])).rows.length, 0);
  const cashReferral = await getReferralId(cashApplication);
  assert.equal((await complete(cashReferral, completionBody, 'staff')).status, 401);
  assert.equal((await complete(cashReferral, { installationComplete: false })).status, 400);
  const tooEarly = await complete(cashReferral);
  assert.ok([400, 409].includes(tooEarly.status), JSON.stringify(tooEarly.body));
  await approveShop(cashApplication, 'cash-shop', 'invitee-cash');
  const unpaid = await complete(cashReferral);
  assert.ok([400, 409].includes(unpaid.status), JSON.stringify(unpaid.body));
  assert.equal(await readEndsAt('inviter-shop'), startingEnd);
  await collect(cashApplication);
  assert.equal(await readEndsAt('inviter-shop'), startingEnd, 'Cash collection alone must not grant a free month.');
  const firstReward = await complete(cashReferral);
  assert.equal(firstReward.status, 201, JSON.stringify(firstReward.body));
  assert.equal(firstReward.body.data.status, 'AWARDED');
  assert.equal(firstReward.body.data.rewardStartsAt, startingEnd);
  const feb = '2099-02-28T08:30:00.000Z';
  assert.equal(firstReward.body.data.rewardEndsAt, feb);
  assert.equal(await readEndsAt('inviter-shop'), feb);
  assert.deepEqual((await complete(cashReferral)).body.data, firstReward.body.data);
  assert.equal(await readEndsAt('inviter-shop'), feb);

  const { applicationId: onlineApplication } = await signup('invitee-online', code, 'CASHFREE');
  await approveShop(onlineApplication, 'online-shop', 'invitee-online');
  const onlineReferral = await getReferralId(onlineApplication);
  await execute(`INSERT INTO installation_checkout_sessions(id, application_id, provider, status, provider_order_id, provider_payment_id, amount, paid_at, metadata)
    SELECT 'online-install', id, 'CASHFREE_PG', 'PAID', 'fixture-online-order', 'fixture-online-payment', installation_amount, ?, ?
    FROM owner_applications WHERE id = ?`, [completedAt, JSON.stringify({ mode: 'production' }), onlineApplication]);
  const wrongMode = await complete(onlineReferral);
  assert.ok([400, 409].includes(wrongMode.status), JSON.stringify(wrongMode.body));
  await execute("UPDATE installation_checkout_sessions SET metadata = ? WHERE id = 'online-install'", [JSON.stringify({ mode: 'sandbox' })]);
  const stacked = await complete(onlineReferral);
  assert.equal(stacked.status, 201, JSON.stringify(stacked.body));
  assert.equal(stacked.body.data.rewardStartsAt, feb);
  const march = '2099-03-28T08:30:00.000Z';
  assert.equal(await readEndsAt('inviter-shop'), march);
  assert.equal((await execute("SELECT last_payment_at FROM subscriptions WHERE id = 'inviter-subscription'")).rows[0].last_payment_at, completedAt);

  const { applicationId: pausedApplication } = await signup('invitee-paused', code);
  await approveShop(pausedApplication, 'paused-shop', 'invitee-paused');
  await collect(pausedApplication);
  await execute("UPDATE organizations SET status = 'SUSPENDED' WHERE id = 'inviter-shop'");
  const pausedReferral = await getReferralId(pausedApplication);
  const deferred = await complete(pausedReferral);
  assert.equal(deferred.status, 201, JSON.stringify(deferred.body));
  assert.equal(deferred.body.data.status, 'DEFERRED');
  assert.equal(await readEndsAt('inviter-shop'), march);
  await execute("UPDATE organizations SET status = 'ACTIVE' WHERE id = 'inviter-shop'");
  const resumed = await complete(pausedReferral);
  assert.equal(resumed.body.data.status, 'AWARDED');
  assert.equal(await readEndsAt('inviter-shop'), '2099-04-28T08:30:00.000Z');
  const admin = new AdminService(database);
  await Promise.all([admin.extendOrganization('inviter-shop', 'admin', { days: 1 }), admin.extendOrganization('inviter-shop', 'admin', { days: 1 })]);
  assert.equal(await readEndsAt('inviter-shop'), '2099-04-30T08:30:00.000Z', 'Both concurrent changes must keep their days.');
  const { applicationId: expiredApplication } = await signup('invitee-expired', code);
  await approveShop(expiredApplication, 'expired-shop', 'invitee-expired');
  await collect(expiredApplication);
  await execute("UPDATE subscriptions SET status = 'EXPIRED', ends_at = '2026-01-01T00:00:00.000Z' WHERE organization_id = 'inviter-shop'");
  const reactivated = await complete(await getReferralId(expiredApplication));
  assert.equal(reactivated.body.data.status, 'AWARDED');
  assert.ok(Math.abs(Date.parse(reactivated.body.data.rewardStartsAt) - Date.now()) < 30_000);
  const current = (await execute("SELECT * FROM subscriptions WHERE organization_id = 'inviter-shop' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.ok(isActiveSubscription(current));
  const { applicationId: recurringApplication } = await signup('invitee-recurring', code);
  await approveShop(recurringApplication, 'recurring-shop', 'invitee-recurring');
  await collect(recurringApplication);
  await execute("UPDATE subscriptions SET provider = 'CASHFREE', provider_subscription_id = 'fixture-mandate' WHERE organization_id = 'inviter-shop'");
  const recurring = await complete(await getReferralId(recurringApplication));
  assert.equal(recurring.body.data.status, 'DEFERRED');
  assert.equal(recurring.body.data.deferredReason, 'RECURRING_SUBSCRIPTION');
  assert.equal(await readEndsAt('inviter-shop'), current.ends_at);

  const ownerList = (await call('/owner/referrals', 'owner')).body.data;
  const otherList = (await call('/owner/referrals', 'other-owner')).body.data;
  const adminList = await call('/admin/owner-referrals', 'admin');
  assert.ok(ownerList.items.some(item => item.id === cashReferral && item.status === 'AWARDED'));
  assert.deepEqual(otherList.items, []);
  assert.ok(!JSON.stringify(ownerList).includes(email('invitee-cash')));
  assert.equal(adminList.status, 200);
  assert.ok(JSON.stringify(adminList.body).includes('Test shop invitee-cash'));
  assert.equal((await execute('SELECT COUNT(*) AS count FROM owner_referrals WHERE awarded_at IS NOT NULL')).rows[0].count, 4);
  const pageSize = adminList.body.data.pageSize;
  for (let index = adminList.body.data.summary.invitedCount; index <= pageSize; index += 1) {
    const uid = `history-${index}`;
    await execute('INSERT INTO user_profiles(firebase_uid, email) VALUES (?, ?)', [uid, email(uid)]);
    await execute(`INSERT INTO owner_applications(id, auth_user_id, email, owner_name, business_name, phone, terms_version, terms_accepted_at)
      VALUES (?, ?, ?, 'Owner', 'History shop', '9990000000', 'test', ?)`, [uid, uid, email(uid), completedAt]);
    await execute('INSERT INTO owner_referrals(id, application_id, referrer_organization_id) VALUES (?, ?, ?)', [uid, uid, 'inviter-shop']);
  }
  const history = await call('/admin/owner-referrals?page=2', 'admin');
  assert.equal(history.status, 200);
  assert.equal(history.body.data.page, 2);
  assert.equal(history.body.data.summary.invitedCount, pageSize + 1);
  assert.equal(history.body.data.items.length, 1);
  const older = history.body.data.items[0];
  const olderSearch = new URLSearchParams({ search: older.referredOwnerEmail.toUpperCase(), status: older.status, page: '2' });
  const olderMatch = await call(`/admin/owner-referrals?${olderSearch}`, 'admin');
  assert.equal(olderMatch.status, 200);
  assert.equal(olderMatch.body.data.page, 1);
  assert.equal(olderMatch.body.data.matchedCount, 1);
  assert.equal(olderMatch.body.data.summary.invitedCount, pageSize + 1);
  assert.deepEqual(olderMatch.body.data.items.map(item => item.id), [older.id]);
  const awarded = await call('/admin/owner-referrals?status=AWARDED', 'admin');
  assert.equal(awarded.body.data.matchedCount, 4);
  assert.ok(awarded.body.data.items.every(item => item.status === 'AWARDED'));
  assert.equal((await call('/admin/owner-referrals?search=%25', 'admin')).body.data.matchedCount, 0);
  assert.equal((await call('/admin/owner-referrals?status=UNKNOWN', 'admin')).status, 400);
  assert.equal((await call(`/admin/owner-referrals?${olderSearch}`, 'staff')).status, 401);
  assert.equal((await execute('PRAGMA foreign_key_check')).rows.length, 0);
  console.log('Owner referral checks passed: private sharing, cross-page search, status filters, verified installation and payment, one-month reward, retry, stacking, and held access.');
} finally {
  await app?.close();
  client.close();
}
