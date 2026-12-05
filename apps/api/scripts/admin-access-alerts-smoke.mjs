import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AdminAccessAlertsController } = require('../dist/admin/admin-access-alerts.controller.js');
const { AdminAuthGuard } = require('../dist/admin/admin-auth.guard.js');
const { FirebaseAdminService } = require('../dist/common/firebase-admin.service.js');
const { TursoService } = require('../dist/database/turso.service.js');

const client = createClient({ url: 'file::memory:' });
const execute = (sql, args = []) => client.execute({ sql, args });
class TestModule {}
Module({
  controllers: [AdminAccessAlertsController],
  providers: [AdminAuthGuard,
    { provide: TursoService, useValue: { execute } },
    { provide: FirebaseAdminService, useValue: { verifyIdToken: async uid => ({ uid, email_verified: false }) } }
  ]
})(TestModule);

let app;
try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations/', import.meta.url)));
  for (const id of ['admin', 'disabled', 'owner', 'shopper']) {
    await execute('INSERT INTO user_profiles(firebase_uid, email, disabled) VALUES (?, ?, ?)', [id, id + '@example.test', Number(id === 'disabled')]);
  }
  await execute("INSERT INTO platform_admins(user_id) VALUES ('admin'), ('disabled')");

  app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const url = (await app.getUrl()) + '/api/admin/access-alerts';
  async function request(uid) {
    const response = await fetch(url, uid ? { headers: { authorization: 'Bearer ' + uid } } : {});
    return [response.status, await response.json(), response.headers.get('cache-control')];
  }
  assert.equal((await request())[0], 401);
  for (const account of ['owner', 'shopper', 'disabled']) assert.equal((await request(account))[0], 401);
  const [emptyStatus, empty, cache] = await request('admin');
  assert.equal(emptyStatus, 200);
  assert.equal(cache, 'private, no-store');
  assert.equal(empty.data.pendingCount, 0);
  assert.deepEqual(empty.data.items, []);
  assert.ok(Number.isFinite(Date.parse(empty.data.checkedAt)));

  await execute(`INSERT INTO owner_applications(id, auth_user_id, email, owner_name, business_name, phone,
    terms_version, terms_accepted_at, created_at)
    VALUES ('request', 'owner', 'owner@example.test', 'Owner fixture', 'New shop', '9000000000', 'test', '2026-12-05', '2026-12-05T08:30:00.000Z')`);
  await execute(`INSERT INTO sales_partners(id, user_id, name, email, phone, created_at)
    VALUES ('request', 'shopper', 'Sales fixture', 'shopper@example.test', '9000000001', '2026-12-05T08:31:00.000Z')`);
  const [status, inbox] = await request('admin');
  assert.equal(status, 200);
  assert.equal(inbox.data.pendingCount, 2);
  assert.deepEqual(inbox.data.items, [
    { key: 'SALES:request', kind: 'SALES', label: 'Sales fixture', createdAt: '2026-12-05T08:31:00.000Z' },
    { key: 'OWNER:request', kind: 'OWNER', label: 'New shop', createdAt: '2026-12-05T08:30:00.000Z' }
  ]);
  assert.equal(JSON.stringify(inbox).includes('@example.test'), false);
  assert.equal((await request('shopper'))[0], 401);

  for (let index = 0; index < 50; index += 1) {
    const id = `bulk-${index}`;
    const code = `TEST${String(index).padStart(8, '0')}`;
    await execute('INSERT INTO user_profiles(firebase_uid, email) VALUES (?, ?)', [id, id + '@example.test']);
    await execute(`INSERT INTO owner_applications(id, auth_user_id, email, owner_name, business_name,
      phone, terms_version, terms_accepted_at, created_at)
      VALUES (?, ?, ?, ?, ?, '9000000000', 'test', '2026-12-05', '2026-12-05T08:29:00.000Z')`, [id, id, id + '@example.test', code, code]);
  }
  const [, full] = await request('admin');
  assert.equal(full.data.pendingCount, 52);
  assert.equal(full.data.items.length, 50);
  assert.equal(full.data.items[0].key, 'SALES:request');
  await execute("UPDATE sales_partners SET status = 'APPROVED' WHERE id = 'request'");
  await execute("UPDATE owner_applications SET status = 'REJECTED' WHERE id = 'request'");
  const [, resolved] = await request('admin');
  assert.equal(resolved.data.pendingCount, 50);
  assert.ok(resolved.data.items.every(item => !item.key.endsWith(':request')));
  console.log('Admin alert feed passed: role isolation, both requests, private data minimized, limit, and reviewed requests removed.');
} finally {
  await app?.close();
  client.close();
}
