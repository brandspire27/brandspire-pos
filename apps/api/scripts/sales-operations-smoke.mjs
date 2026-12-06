import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';
import { SalesPayoutService } from '../dist/sales/sales-payout.js';
import { SalesTrainingService } from '../dist/sales/sales-training.js';
import { SalesService } from '../dist/sales/sales.service.js';

const client = createClient({ url: 'file::memory:' });
const database = {
  execute: (sql, args = []) => client.execute({ sql, args }),
  async transaction(work) {
    const tx = await client.transaction('write');
    try {
      const result = await work(tx);
      await tx.commit();
      return result;
    } catch (error) {
      await tx.rollback();
      throw error;
    } finally {
      tx.close();
    }
  }
};
const sql = database.execute;
const status = code => error => error.getStatus?.() === code;
const videoObjects = new Set();
const storage = {
  async uploadSalesTrainingVideo(id) {
    const key = `sales-training/${id}.mp4`;
    videoObjects.add(key);
    return key;
  },
  async createSalesTrainingUrl(key) {
    assert.ok(videoObjects.has(key));
    return `https://video.example.test/${key}?fixture=signed`;
  },
  async removeSalesTrainingObject(key) { videoObjects.delete(key); }
};
const sales = new SalesService(database);
const training = new SalesTrainingService(database, storage, sales);
const payout = new SalesPayoutService(database, sales);
const admin = 'fixture-admin';
const partnerId = randomUUID();
const otherId = randomUUID();
const request = uid => ({ firebaseUid: uid, firebaseEmail: `${uid}@example.test`, firebaseEmailVerified: true });
const partner = request('fixture-partner');
const other = request('fixture-other');
const pending = request('fixture-pending');
const key = Buffer.alloc(32, 7).toString('base64');

try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations/', import.meta.url)));
  for (const uid of [admin, 'fixture-partner', 'fixture-other', 'fixture-pending', 'fixture-owner']) {
    await sql('INSERT INTO user_profiles(firebase_uid, email) VALUES (?, ?)', [uid, request(uid).firebaseEmail]);
  }
  for (const [id, identity, state] of [[partnerId, partner, 'APPROVED'], [otherId, other, 'APPROVED'], [randomUUID(), pending, 'PENDING']]) {
    await sql('INSERT INTO sales_partners(id, user_id, name, email, phone, status) VALUES (?, ?, ?, ?, ?, ?)',
      [id, identity.firebaseUid, 'Fixture Partner', identity.firebaseEmail, '9990000000', state]);
  }

  const holder = { accountName: 'Fixture Holder', mobileNumber: '9876500099' };
  const bank = { method: 'BANK', ...holder, accountNumber: '123456789012', ifsc: 'TEST0123456' };
  const upiDetails = { method: 'UPI', upiId: 'fixture@payments' };
  const qr = { method: 'QR', mimeType: 'image/png', imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lKkAAAAASUVORK5CYII=' };
  delete process.env.SALES_PAYOUT_ENCRYPTION_KEY;
  assert.equal((await payout.own(partner)).configured, false);
  await assert.rejects(payout.save(partner, bank), status(503));
  process.env.SALES_PAYOUT_ENCRYPTION_KEY = key;
  await assert.rejects(payout.save(pending, bank), status(403));
  for (const method of [bank, upiDetails, qr]) {
    await assert.rejects(payout.save(partner, { ...method, ...holder, accountName: '' }), status(400));
    await assert.rejects(payout.save(partner, { ...method, ...holder, mobileNumber: undefined }), status(400));
    await assert.rejects(payout.save(partner, { ...method, ...holder, mobileNumber: '12345' }), status(400));
  }
  await assert.rejects(payout.save(partner, { ...qr, ...holder, imageBase64: Buffer.from('Not a PNG image').toString('base64') }), status(400));
  const saved = await payout.save(partner, { ...bank, mobileNumber: '+91 98765-00099' });
  assert.equal(saved.masked, 'Account ending 9012');
  assert.equal(saved.holderDetailsRequired, false);
  assert.ok(saved.holderMobileMasked.endsWith('0099'));
  assert.ok(!JSON.stringify(saved).includes(bank.accountNumber));
  assert.ok(!JSON.stringify(saved).includes(holder.mobileNumber));
  assert.ok(!JSON.stringify(saved).includes(holder.accountName));
  const stored = (await sql('SELECT * FROM sales_payout_destinations WHERE partner_id = ?', [partnerId])).rows[0];
  const decoded = Buffer.from(stored.encrypted_details, 'base64').toString('utf8');
  assert.ok(!decoded.includes(bank.accountNumber));
  assert.ok(!decoded.includes(bank.accountName));
  assert.ok(!decoded.includes(holder.mobileNumber));
  assert.equal((await payout.own(other)).method, null);
  assert.deepEqual((await payout.reveal(partnerId, admin)).details, bank);
  assert.equal((await sql("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'SALES_PAYOUT_DESTINATION_VIEWED'")).rows[0].total, 1);

  const installments = [];
  for (const [index, credit, commission] of [[1, partnerId, 10001], [2, partnerId, 11002], [3, otherId, 3100]]) {
    const orgId = randomUUID();
    const id = randomUUID();
    await sql('INSERT INTO organizations(id, name, slug, owner_user_id) VALUES (?, ?, ?, ?)', [orgId, 'Fixture Shop', `fixture-shop-${index}`, 'fixture-owner']);
    await sql('INSERT INTO sales_installations(id, partner_id, organization_id, commission_paise, reference, created_by) VALUES (?, ?, ?, ?, ?, ?)',
      [id, credit, orgId, commission, `fixture-${index}`, admin]);
    installments.push(id);
  }
  const record = { partnerId, installationIds: installments.slice(0, 2), destinationVersion: stored.version, reference: 'FIXTURE-PAYOUT-001' };
  await payout.save(partner, { ...upiDetails, ...holder });
  await assert.rejects(payout.record(admin, record), status(409));
  const upi = await payout.reveal(partnerId, admin);
  assert.equal(upi.masked, 'f***@payments');
  record.destinationVersion = upi.version;
  await assert.rejects(payout.record(admin, { ...record, installationIds: installments }), status(409));
  await assert.rejects(payout.record(admin, { ...record, installationIds: [installments[0], installments[0]] }), status(400));
  process.env.SALES_PAYOUT_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString('base64');
  await assert.rejects(payout.record(admin, record), status(503));
  process.env.SALES_PAYOUT_ENCRYPTION_KEY = key;
  assert.deepEqual((await sales.dashboard(partner)).summary, {
    installations: 2, earnedPaise: 21003, paidPaise: 0, balancePaise: 21003, referralEarnedPaise: 0, referralPaidPaise: 0
  });
  const paid = await payout.record(admin, record);
  assert.equal(paid.amountPaise, 21003);
  assert.deepEqual(await payout.record(admin, { ...record, reference: record.reference.toLowerCase() }), paid);
  await assert.rejects(payout.record(admin, { ...record, reference: 'FIXTURE-REPLAY-002' }), status(409));
  await assert.rejects(payout.record(admin, { ...record, installationIds: [installments[0]] }), status(409));
  assert.deepEqual((await sales.dashboard(partner)).summary, {
    installations: 2, earnedPaise: 21003, paidPaise: 21003, balancePaise: 0, referralEarnedPaise: 0, referralPaidPaise: 0
  });
  assert.equal((await payout.own(other)).history.length, 0);
  const rewardId = randomUUID();
  await sql(`INSERT INTO sales_referral_rewards(id, referrer_partner_id, referred_partner_id, installation_id, amount_paise)
    VALUES (?, ?, ?, ?, 10000)`, [rewardId, partnerId, otherId, installments[2]]);
  const more = randomUUID();
  const mixedOrg = randomUUID();
  await sql('INSERT INTO organizations(id, name, slug, owner_user_id) VALUES (?, ?, ?, ?)', [mixedOrg, 'Fixture Mixed Shop', 'fixture-mixed-shop', 'fixture-owner']);
  await sql(`INSERT INTO sales_installations(id, partner_id, organization_id, commission_paise, reference, created_by)
    VALUES (?, ?, ?, 6500, 'fixture-mixed', ?)`, [more, partnerId, mixedOrg, admin]);
  const legacyVersion = randomUUID();
  const legacyNonce = randomBytes(12);
  const legacyCipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), legacyNonce);
  legacyCipher.setAAD(Buffer.from(`brandspire:sales:payout:v1:${otherId}:${legacyVersion}:QR`));
  const legacyBytes = Buffer.concat([legacyCipher.update(JSON.stringify(qr), 'utf8'), legacyCipher.final()]);
  const legacyEncrypted = Buffer.concat([legacyNonce, legacyCipher.getAuthTag(), legacyBytes]).toString('base64');
  await sql(`INSERT INTO sales_payout_destinations(partner_id, method, masked, encrypted_details, version)
    VALUES (?, 'QR', 'Payment QR', ?, ?)`, [otherId, legacyEncrypted, legacyVersion]);
  const legacy = await payout.own(other);
  assert.equal(legacy.holderDetailsRequired, true);
  assert.equal((await payout.reveal(otherId, admin)).details, null);
  await assert.rejects(payout.record(admin, {
    partnerId: otherId, installationIds: [installments[2]], reference: 'FIXTURE-LEGACY-DETAILS', destinationVersion: legacyVersion
  }), status(409));
  const updated = await payout.updateHolder(other, { ...holder, destinationVersion: legacyVersion });
  assert.equal(updated.holderDetailsRequired, false);
  assert.notEqual(updated.version, legacyVersion);
  await assert.rejects(payout.updateHolder(other, { ...holder, destinationVersion: legacyVersion }), status(409));
  assert.deepEqual((await payout.reveal(otherId, admin)).details, { ...qr, ...holder });
  const freshQr = await payout.save(other, { ...qr, ...holder });
  assert.equal(freshQr.method, 'QR');
  const otherPayout = await payout.reveal(otherId, admin);
  await assert.rejects(payout.record(admin, {
    partnerId: otherId, rewardIds: [rewardId], reference: 'FIXTURE-FOREIGN-REWARD', destinationVersion: otherPayout.version
  }), status(409));
  const mixedRecord = { ...record, installationIds: [more], rewardIds: [rewardId], reference: 'FIXTURE-MIXED-PAYOUT' };
  const mixed = await payout.record(admin, mixedRecord);
  assert.equal(mixed.amountPaise, 16500);
  assert.deepEqual(await payout.record(admin, mixedRecord), mixed);
  const mixedSummary = (await sales.dashboard(partner)).summary;
  assert.equal(mixedSummary.referralPaidPaise, 10000);
  assert.equal(mixedSummary.balancePaise, 0);

  const fields = { title: 'How to set up a shop', description: 'Owner guide', required: 'true', durationSeconds: '25' };
  await assert.rejects(training.upload(admin, fields, { mimetype: 'image/png', buffer: Buffer.alloc(32) }), status(400));
  const { id: lesson } = await training.upload(admin, fields, { mimetype: 'video/mp4', buffer: Buffer.alloc(32) });
  assert.equal((await training.adminList()).items[0].published, false);
  assert.equal((await training.ownList(partner)).items.length, 0);
  await training.publish(admin, lesson, { published: true });
  assert.equal((await training.ownList(partner)).items[0].required, true);
  await assert.rejects(training.play(pending, lesson), status(403));
  const playback = await training.play(partner, lesson);
  assert.ok(playback.url.startsWith('https://video.example.test/sales-training/'));
  await assert.rejects(training.complete(partner, lesson, { sessionId: playback.sessionId }), status(409));
  const finishedAt = new Date(Date.now() - 27_000).toISOString();
  await sql('UPDATE sales_training_playback SET opened_at = ? WHERE id = ?', [finishedAt, playback.sessionId]);
  await assert.rejects(training.complete(other, lesson, { sessionId: playback.sessionId }), status(409));
  const completion = await training.complete(partner, lesson, { sessionId: playback.sessionId });
  assert.deepEqual(await training.complete(partner, lesson, { sessionId: playback.sessionId }), completion);
  assert.equal((await training.adminList()).items[0].completedCount, 1);
  const otherPlayback = await training.play(other, lesson);
  await training.publish(admin, lesson, { published: false });
  await assert.rejects(training.complete(other, lesson, { sessionId: otherPlayback.sessionId }), status(409));
  await assert.rejects(training.play(other, lesson), status(404));
  assert.equal((await training.ownList(partner)).items.length, 0);
  assert.equal((await sql('PRAGMA foreign_key_check')).rows.length, 0);
  console.log('Sales payout and training smoke passed (encrypted details, payout retries, and lesson access).');
} finally {
  delete process.env.SALES_PAYOUT_ENCRYPTION_KEY;
  client.close();
}
