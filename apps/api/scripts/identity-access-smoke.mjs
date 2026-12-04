import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

Object.assign(process.env, {
  APP_ENV: 'development', FIREBASE_PROJECT_ID: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: 'test',
  CASHFREE_ENV: 'sandbox', CASHFREE_CLIENT_ID: 'test', CASHFREE_CLIENT_SECRET: 'test'
});
const { AdminService } = await import('../dist/admin/admin.service.js');
const { AuthService } = await import('../dist/auth/auth.service.js');
const { FirebaseAuthGuard } = await import('../dist/common/firebase-auth.guard.js');
const { OwnerAuthGuard } = await import('../dist/owner/owner-auth.guard.js');
const { OwnerService } = await import('../dist/owner/owner.service.js');
const client = createClient({ url: 'file::memory:' });
let lastWrite = Promise.resolve();
let beforeNextWrite;
let databaseRequests = 0;
const database = {
  execute(sql, args = []) {
    databaseRequests += 1;
    return client.execute({ sql, args });
  },
  transaction(work) {
    const beforeWrite = beforeNextWrite;
    beforeNextWrite = undefined;
    const operation = lastWrite.then(async () => {
      await beforeWrite?.();
      const connection = await client.transaction('write');
      try {
        const result = await work(connection);
        await connection.commit();
        return result;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally { connection.close(); }
    });
    lastWrite = operation.catch(() => {});
    return operation;
  }
};
const tokens = new Map();
const resets = [];
const accounts = new Map();
const firebase = {
  verifyIdToken: async token => {
    assert.ok(tokens.has(token), 'Only fixture authentication is supported');
    return tokens.get(token);
  },
  auth: () => ({
    getUser: async uid => accounts.get(uid),
    updateUser: async uid => { resets.push(uid); }
  })
};
const auth = new AuthService(database);
const admin = new AdminService(database, { refreshForApplication: async () => ({ provider: 'CASHFREE_PG', status: 'PAID', provider_order_id: 'payment-order' }) }, firebase);
const owner = new OwnerService(database, firebase);
const profileGuard = new FirebaseAuthGuard(firebase, database);
const ownerGuard = new OwnerAuthGuard(firebase, database);
const context = request => ({ switchToHttp: () => ({ getRequest: () => request }) });
const sql = database.execute;
const email = uid => `${uid}@example.test`;
const signIn = uid => ({ firebaseUid: uid, firebaseEmail: email(uid) });
const body = (installationPaymentMethod = 'CASH_ON_INSTALLATION') => ({
  ownerName: 'Example Owner', businessName: 'Example Shop', phone: '9876543210',
  state: 'Delhi', address: 'Example test address', preferredLanguage: 'en', termsVersion: 'test', termsAccepted: true,
  installationPackageCode: 'SCH_58MM', installationPaymentMethod
});
const approve = applicationId => admin.approve(applicationId, 'admin', { accessMode: 'TRIAL', durationDays: 3 });
const status = (code, message) => error => error.getStatus?.() === code && message.test(error.message);
async function expectRoute(uid, route) {
  const before = databaseRequests;
  assert.deepEqual(await auth.postLoginRoute(uid), { route });
  assert.equal(databaseRequests - before, 1, 'The login destination must resolve in one database request');
}

try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  for (const uid of ['admin', 'disabled', 'existing-owner', 'staff', 'shared-staff', 'privileged-staff']) {
    await sql('INSERT INTO user_profiles(firebase_uid, email) VALUES (?, ?)', [uid, email(uid)]);
    tokens.set(uid, { uid, email: email(uid), email_verified: true });
  }
  await sql(`UPDATE user_profiles SET disabled = 1 WHERE firebase_uid = 'disabled'`);
  await sql(`INSERT INTO platform_admins(user_id) VALUES ('admin'), ('privileged-staff')`);
  await sql(`INSERT INTO organizations(id, name, slug, status, owner_user_id) VALUES
    ('shop', 'Shop', 'shop', 'ACTIVE', 'existing-owner'), ('other', 'Other', 'other', 'ACTIVE', 'existing-owner')`);
  for (const [id, shop, role] of [['existing-owner', 'shop', 'OWNER'], ['existing-owner', 'other', 'STAFF'], ['staff', 'shop', 'STAFF'],
    ['shared-staff', 'shop', 'STAFF'], ['shared-staff', 'other', 'STAFF'], ['privileged-staff', 'shop', 'STAFF']]) {
    await sql(`INSERT INTO organization_members(id, organization_id, user_id, role) VALUES (?, ?, ?, ?)`, [`${shop}:${id}`, shop, id, role]);
    if (shop === 'shop' && role === 'STAFF') await sql(`INSERT INTO staff_profiles(user_id, organization_id, full_name, email) VALUES (?, ?, ?, ?)`, [id, shop, id, email(id)]);
  }
  await expectRoute('admin', '/admin');
  await expectRoute('privileged-staff', '/admin');
  await expectRoute('existing-owner', '/owner');
  await expectRoute('staff', '/staff');
  await expectRoute('no-application', '/');
  await assert.rejects(profileGuard.canActivate(context({ headers: { authorization: 'Bearer disabled' } })), status(401, /disabled/));
  const ownerRequest = { headers: { authorization: 'Bearer existing-owner' }, organizationId: 'other' };
  assert.equal(await ownerGuard.canActivate(context(ownerRequest)), true);
  assert.equal(ownerRequest.organizationId, 'shop');
  await assert.rejects(ownerGuard.canActivate(context({ headers: { authorization: 'Bearer staff' } })), status(401, /Owner/));
  await assert.rejects(auth.submitOwnerApplication(signIn('staff'), body()), status(409, /separate owner/));
  await assert.rejects(auth.submitOwnerApplication(signIn('admin'), body()), status(409, /separate owner/));

  for (const uid of ['shared-staff', 'privileged-staff']) {
    await assert.rejects(owner.resetStaffPassword('shop', 'existing-owner', uid, { temporaryPassword: 'test-password' }), status(404, /dedicated/));
  }
  await assert.rejects(owner.resetStaffPassword('other', 'existing-owner', 'staff', { temporaryPassword: 'test-password' }), status(404, /dedicated/));
  assert.deepEqual(resets, []);
  await owner.resetStaffPassword('shop', 'existing-owner', 'staff', { temporaryPassword: 'test-password' });
  assert.deepEqual(resets, ['staff']);
  await assert.rejects(owner.setStaffStatus('shop', 'existing-owner', 'staff', { active: true }), status(403, /Subscription/));
  assert.equal((await owner.setStaffStatus('shop', 'existing-owner', 'staff', { active: false })).active, false);
  await expectRoute('staff', '/');
  await sql(`INSERT INTO subscriptions(id, organization_id, status, starts_at, ends_at) VALUES ('sub', 'shop', 'TRIAL', ?, ?)`, [new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 3600000).toISOString()]);
  assert.equal((await owner.setStaffStatus('shop', 'existing-owner', 'staff', { active: true })).active, true);
  await sql(`UPDATE organizations SET status = 'SUSPENDED' WHERE id = 'shop'`);
  await assert.rejects(owner.assertOperationalAccess('shop'), status(403, /suspended/));
  // Account status remains readable for a suspended owner, while closed shops lose access.
  assert.equal(await ownerGuard.canActivate(context(ownerRequest)), true);
  await sql(`UPDATE organizations SET status = 'CLOSED' WHERE id = 'shop'`);
  await assert.rejects(ownerGuard.canActivate(context(ownerRequest)), status(401, /Owner/));

  const first = await auth.submitOwnerApplication(signIn('applicant'), body());
  await expectRoute('applicant', '/auth/status');
  assert.equal((await auth.submitOwnerApplication(signIn('applicant'), body())).applicationId, first.applicationId);
  await assert.rejects(auth.submitOwnerApplication(signIn('applicant'), body('CASHFREE')), status(409, /payment choice/));
  for (const claims of [{ emailVerified: false }, { disabled: true }, { email: 'different@example.test' }]) {
    accounts.set('applicant', { email: email('applicant'), emailVerified: true, ...claims });
    await assert.rejects(approve(first.applicationId), status(400, /verify/));
  }
  accounts.set('applicant', { email: email('applicant'), emailVerified: true });
  const approvals = await Promise.allSettled([approve(first.applicationId), approve(first.applicationId)]);
  assert.equal(approvals.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((await sql(`SELECT count(*) AS count FROM organizations WHERE owner_user_id = 'applicant'`)).rows[0].count, 1);
  assert.equal((await sql(`SELECT count(*) AS count FROM organization_members WHERE user_id = 'applicant'`)).rows[0].count, 1);
  await expectRoute('applicant', '/owner');

  const cashfree = await auth.submitOwnerApplication(signIn('cashfree'), body('CASHFREE'));
  accounts.set('cashfree', { email: email('cashfree'), emailVerified: true });
  await assert.rejects(approve(cashfree.applicationId), status(409, /payment changed/));
  const amount = (await sql('SELECT installation_amount FROM owner_applications WHERE id = ?', [cashfree.applicationId])).rows[0].installation_amount;
  await sql(`INSERT INTO installation_checkout_sessions(id, application_id, provider, provider_order_id, provider_payment_id, amount, status, metadata)
    VALUES ('charge', ?, 'CASHFREE_PG', 'payment-order', 'payment-id', ?, 'PAID', '{"mode":"sandbox"}')`, [cashfree.applicationId, amount - 1]);
  await assert.rejects(approve(cashfree.applicationId), status(409, /payment changed/));
  await sql(`UPDATE installation_checkout_sessions SET amount = ? WHERE id = 'charge'`, [amount]);
  await sql(`UPDATE installation_checkout_sessions SET metadata = '{"mode":"production"}' WHERE id = 'charge'`);
  await assert.rejects(approve(cashfree.applicationId), status(409, /payment changed/));
  await sql(`UPDATE installation_checkout_sessions SET metadata = '{"mode":"sandbox"}' WHERE id = 'charge'`);
  assert.ok((await approve(cashfree.applicationId)).organizationId);

  const pending = await auth.submitOwnerApplication(signIn('pending'), body());
  beforeNextWrite = async () => sql(`UPDATE installation_checkout_sessions SET status = 'COLLECTED' WHERE application_id = ?`, [pending.applicationId]);
  await assert.rejects(admin.reject(pending.applicationId, 'admin', 'Review cancelled'), status(409, /payment changed/));
  assert.equal((await auth.ownerApplication('pending')).status, 'PENDING');
  console.log('Identity access passed: disabled accounts, server-selected shop, dedicated staff password control, subscription gates, verified owner promotion, atomic approval, payment evidence and concurrent review decisions.');
} finally { client.close(); }
