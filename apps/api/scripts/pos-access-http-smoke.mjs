import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { Module, UnauthorizedException } = require('@nestjs/common');
const { FirebaseAdminService } = require('../dist/common/firebase-admin.service.js');
const { TursoService } = require('../dist/database/turso.service.js');
const { R2Service } = require('../dist/storage/r2.service.js');
const { PosAuthGuard } = require('../dist/pos/pos-auth.guard.js');
const { PosController } = require('../dist/pos/pos.controller.js');
const { PosService } = require('../dist/pos/pos.service.js');
const { PosAssistService } = require('../dist/pos/pos-assist.service.js');

const client = createClient({ url: 'file::memory:' });
const database = {
  execute: (sql, args = []) => client.execute({ sql, args }),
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
const owners = { 'shop-a': 'owner-a', 'shop-b': 'owner-b' };
let signedDownloads = 0;
let uploads = 0;
const storage = {
  async createDownloadUrl(organizationId, objectKey) {
    assert.ok(objectKey.startsWith(organizationId + '/'));
    signedDownloads++;
    return 'https://files.example.test/signed';
  },
  async uploadBusinessFile(organizationId, contentType, body) {
    uploads++;
    return { key: organizationId + '/test-product-image.png', contentType, size: body.length };
  }
};
class PosTestModule {}
Module({
  controllers: [PosController],
  providers: [
    PosService, PosAuthGuard,
    { provide: PosAssistService, useValue: { draft: async () => ({ kind: 'local-test' }) } },
    { provide: TursoService, useValue: database },
    { provide: R2Service, useValue: storage },
    { provide: FirebaseAdminService, useValue: { verifyIdToken: async uid => {
      if (!['owner-a', 'owner-b', 'staff-a'].includes(uid)) throw new UnauthorizedException('Invalid test session');
      return { uid };
    } } }
  ]
})(PosTestModule);

let app;
try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  for (const uid of [...Object.values(owners), 'staff-a']) {
    await database.execute('INSERT INTO user_profiles(firebase_uid,email) VALUES (?,?)', [uid, uid + '@example.test']);
  }
  const expiry = new Date(Date.now() + 60_000).toISOString();
  for (const [shop, owner] of Object.entries(owners)) {
    await database.execute("INSERT INTO organizations(id,name,slug,status,owner_user_id) VALUES (?,?,?,'ACTIVE',?)", [shop, shop, shop, owner]);
    await database.execute("INSERT INTO organization_members(id,organization_id,user_id,role) VALUES (?,?,?,'OWNER')", [randomUUID(), shop, owner]);
    await database.execute('INSERT INTO organization_settings(organization_id) VALUES (?)', [shop]);
    await database.execute("INSERT INTO subscriptions(id,organization_id,status,ends_at) VALUES (?,?,'ACTIVE',?)", [randomUUID(), shop, expiry]);
  }
  await database.execute("INSERT INTO organization_members(id,organization_id,user_id,role) VALUES (?,'shop-a','staff-a','STAFF')", [randomUUID()]);
  const pos = new PosService(database);
  const product = await pos.createProduct('shop-a', 'owner-a', { name: 'Fixture product', selling_price: 10, stock: 20 });
  const customer = await pos.createCustomer('shop-a', 'owner-a', { name: 'Fixture customer' });
  const { invoice_id: invoice } = await pos.createInvoice('shop-a', 'owner-a', 'OWNER', { customerId: customer, items: [{ productId: product, quantity: 1 }] });
  const file = {};
  for (const purpose of ['INVOICE_PDF', 'PRODUCT_IMAGE', 'BUSINESS_LOGO', 'REPORT_EXPORT', 'DOCUMENT']) {
    file[purpose] = randomUUID();
    await database.execute("INSERT INTO file_objects(id,organization_id,object_key,purpose,original_name,content_type,size_bytes,uploaded_by) VALUES (?,'shop-a',?,?, 'test.pdf','application/pdf',10,'owner-a')",
      [file[purpose], 'shop-a/' + file[purpose], purpose]);
  }
  app = await NestFactory.create(PosTestModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/pos';
  async function call(path, token, method = 'GET', data) {
    const headers = token ? { authorization: 'Bearer ' + token } : {};
    if (data !== undefined && !(data instanceof FormData)) headers['content-type'] = 'application/json';
    const body = data instanceof FormData ? data : JSON.stringify(data);
    const response = await fetch(base + path, { method, headers, body });
    const result = await response.json();
    return { status: response.status, result };
  }
  const ownerOnly = [
    ['DELETE', '/products/' + product], ['PATCH', '/products/' + product + '/price'],
    ['DELETE', '/customers/' + customer], ['PUT', '/settings'],
    ['POST', '/invoices/' + invoice + '/payments'], ['POST', '/invoices/' + invoice + '/cancel'],
    ['POST', '/invoices/' + invoice + '/credit-notes'], ['POST', '/products/' + product + '/adjust-stock'],
    ['GET', '/returns/invoices'], ['GET', '/returns/invoices/' + invoice + '/items'],
    ['GET', '/inventory/movements'], ['GET', '/customers/' + customer + '/ledger'],
    ['GET', '/reports/summary'], ['GET', '/reports/gst-summary'], ['GET', '/dashboard']
  ];
  for (const [method, path] of ownerOnly) {
    const data = method === 'GET' ? undefined : {};
    assert.equal((await call(path, undefined, method, data)).status, 401, path + ' requires authentication');
    assert.equal((await call(path, 'staff-a', method, data)).status, 403, path + ' requires an owner');
  }
  for (const path of ['/products/' + product, '/customers/' + customer, '/invoices/' + invoice, '/files/' + file.INVOICE_PDF + '/download']) {
    assert.equal((await call(path, 'owner-b')).status, 404, path + ' is scoped to the current shop');
    assert.equal((await call(path, 'staff-a')).status, 200, path + ' remains available to the shop staff');
  }
  assert.equal((await call('/dashboard', 'owner-a')).status, 200);
  assert.equal((await call('/billing-policy', 'staff-a')).result.data.editableProductPrices, false);
  assert.equal((await call('/billing-policy', 'owner-a')).result.data.editableProductPrices, true);
  for (const purpose of ['REPORT_EXPORT', 'DOCUMENT']) {
    assert.equal((await call('/files/' + file[purpose] + '/download', 'staff-a')).status, 404);
    assert.equal((await call('/files/' + file[purpose] + '/download', 'owner-a')).status, 200);
  }
  function testUpload(purpose) {
    const data = new FormData();
    data.set('purpose', purpose);
    data.set('file', new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }), 'test.png');
    return data;
  }
  assert.equal((await call('/files', 'staff-a', 'POST', testUpload('BUSINESS_LOGO'))).status, 403);
  assert.equal((await call('/files', 'staff-a', 'POST', testUpload('PRODUCT_IMAGE'))).status, 201);
  assert.equal(signedDownloads, 3);
  assert.equal(uploads, 1);
  await database.execute("UPDATE subscriptions SET status='GRACE_PERIOD',ends_at='2000-01-01',grace_ends_at=? WHERE organization_id='shop-a'", [expiry]);
  assert.equal((await call('/workspace', 'staff-a')).result.data.endsAt, expiry);
  assert.equal((await call('/products', 'staff-a', 'POST', { name: 'Grace period product', selling_price: 1 })).status, 201);
  await database.execute("UPDATE subscriptions SET status='ACTIVE',ends_at=NULL,grace_ends_at=NULL WHERE organization_id='shop-a'");
  assert.equal((await call('/products', 'staff-a', 'POST', { name: 'New product', selling_price: 1 })).status, 403);
  assert.equal((await call('/invoices/' + invoice, 'staff-a')).status, 200, 'Historical receipts remain available');
  await database.execute("UPDATE organization_members SET active=0 WHERE user_id='staff-a'");
  assert.equal((await call('/workspace', 'staff-a')).status, 401);
  await database.execute("UPDATE user_profiles SET disabled=1 WHERE firebase_uid='owner-a'");
  assert.equal((await call('/workspace', 'owner-a')).status, 401);
  await database.execute("UPDATE organizations SET status='SUSPENDED' WHERE id='shop-b'");
  assert.equal((await call('/workspace', 'owner-b')).status, 401);
  console.log('POS authorization HTTP passed: owner routes, tenant boundaries, file visibility and uploads, subscription expiry, disabled users, suspended shops, and historical reads.');
} finally {
  await app?.close();
  client.close();
}
