import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';
const { PosService } = await import('../dist/pos/pos.service.js');
const client = createClient({ url: 'file::memory:' });
let writer = Promise.resolve();
const database = {
  execute: (sql, args = []) => client.execute({ sql, args }),
  transaction(work) {
    const next = writer.then(async () => {
      const tx = await client.transaction('write');
      try { const result = await work(tx); await tx.commit(); return result; }
      catch (error) { await tx.rollback(); throw error; }
      finally { tx.close(); }
    });
    writer = next.catch(() => {});
    return next;
  }
};
const pos = new PosService(database);
const close = (actual, expected) => assert.ok(Math.abs(Number(actual) - expected) < 1e-8, `${actual} != ${expected}`);
try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  for (const id of ['owner', 'staff']) await database.execute('INSERT INTO user_profiles(firebase_uid,email) VALUES (?,?)', [id, `${id}@example.test`]);
  for (const id of ['shop', 'other']) {
    await database.execute('INSERT INTO organizations(id,name,slug,owner_user_id,state) VALUES (?,?,?,?,?)', [id, id, id, 'owner', 'Maharashtra']);
    await database.execute('INSERT INTO organization_settings(organization_id) VALUES (?)', [id]);
  }
  assert.equal((await pos.billingPolicy('shop')).editableItemPrices, true);
  assert.equal((await pos.billingPolicy('shop', 'OWNER')).editableProductPrices, true);
  assert.equal((await pos.billingPolicy('shop', 'STAFF')).editableProductPrices, false);
  const product = await pos.createProduct('shop', 'owner', { name: 'Milk', selling_price: 100, tax_rate: 18, stock: 20 });
  const request = { sellingPrice: 125.5, expectedPrice: 100, operationId: randomUUID() };
  const updated = await pos.updateProductPrice('shop', 'owner', 'OWNER', product, request);
  assert.deepEqual(updated, { id: product, selling_price: 125.5 });
  assert.deepEqual(await pos.updateProductPrice('shop', 'owner', 'OWNER', product, request), updated);
  close((await pos.product('shop', product)).stock, 20);
  const audit = (await database.execute("SELECT * FROM audit_logs WHERE action='PRODUCT_PRICE_UPDATED'")).rows;
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(audit[0].summary), { previousPrice: 100, sellingPrice: 125.5 });
  await assert.rejects(pos.updateProductPrice('shop', 'owner', 'OWNER', product, { ...request, sellingPrice: 90 }), /different details/);
  await assert.rejects(pos.updateProductPrice('shop', 'owner', 'OWNER', product, { ...request, operationId: randomUUID() }), /another device/);
  await assert.rejects(pos.updateProductPrice('other', 'owner', 'OWNER', product, { ...request, operationId: randomUUID() }), /not found/);
  for (const price of [-1, NaN, Infinity, -Infinity, null, '', '10', 1.001, Number.MAX_VALUE]) {
    await assert.rejects(pos.updateProductPrice('shop', 'owner', 'OWNER', product, { ...request, expectedPrice: 125.5, sellingPrice: price, operationId: randomUUID() }));
    await assert.rejects(pos.createInvoice('shop', 'owner', 'OWNER', { items: [{ productId: product, quantity: 1, unitPrice: price }] }));
  }
  await assert.rejects(pos.updateProductPrice('shop', 'owner', 'OWNER', product, { ...request, expectedPrice: 125.5, stock: 999, operationId: randomUUID() }));
  const staffPrice = { sellingPrice: 0, expectedPrice: 125.5, operationId: randomUUID() };
  await assert.rejects(pos.updateProductPrice('shop', 'staff', 'STAFF', product, staffPrice), /Owner access/);
  close((await pos.product('shop', product)).selling_price, 125.5);
  await pos.updateProductPrice('shop', 'owner', 'OWNER', product, { sellingPrice: 100, expectedPrice: 125.5, operationId: randomUUID() });

  for (const inclusive of [false, true]) {
    const p = inclusive ? await pos.createProduct('shop', 'owner', { name: 'Inclusive', selling_price: 118, tax_rate: 18, tax_inclusive: true, stock: 10 }) : product;
    const input = {
      clientInvoiceId: randomUUID(),
      items: [{ productId: p, quantity: 2, expectedPrice: inclusive ? 118 : 100, expectedTax: 18, expectedInclusive: inclusive, unitPrice: inclusive ? 94.4 : 80 }],
      discountType: 'PERCENT', discountValue: 10, serviceCharge: 10, serviceChargeTaxRate: 5
    };
    const bill = await pos.createInvoice('shop', 'owner', 'OWNER', input);
    close(bill.grand_total, 180.42);
    const detail = await pos.invoiceDetail('shop', bill.invoice_id);
    close(detail.items[0].unit_price, inclusive ? 94.4 : 80);
    close(detail.items[0].line_total, 169.92);
    close(detail.invoice.subtotal, 160);
    close(detail.invoice.discount_amount, 16);
    close((await pos.product('shop', p)).selling_price, inclusive ? 118 : 100);
    const stock = Number((await pos.product('shop', p)).stock);
    await pos.updateProductPrice('shop', 'owner', 'OWNER', p, { sellingPrice: 150, expectedPrice: inclusive ? 118 : 100, operationId: randomUUID() });
    assert.deepEqual(await pos.createInvoice('shop', 'owner', 'OWNER', input), bill, 'Exact replay returns original invoice even after catalogue changes');
    close((await pos.product('shop', p)).stock, stock);
    await assert.rejects(pos.createInvoice('shop', 'owner', 'OWNER', { ...input, items: [{ ...input.items[0], unitPrice: 70 }] }), /already saved with different details/);
    await assert.rejects(pos.createInvoice('shop', 'owner', 'OWNER', { ...input, clientInvoiceId: randomUUID() }), /Price or tax changed/);
    const returnable = await pos.returnableInvoiceItems('shop', bill.invoice_id);
    const credit = await pos.issueCreditNote('shop', 'owner', bill.invoice_id, { operationId: randomUUID(), reason: 'Test return', refundMethod: 'CASH', items: [{ invoice_item_id: returnable[0].id, quantity: 2 }] });
    close(credit.total_amount, 180.42);
  }
  const freeInput = { clientInvoiceId: randomUUID(), items: [{ productId: product, quantity: 1, expectedPrice: 150, unitPrice: 0 }] };
  const staffStock = Number((await pos.product('shop', product)).stock);
  await assert.rejects(pos.createInvoice('shop', 'staff', 'STAFF', freeInput), /owner billing policy/);
  close((await pos.product('shop', product)).stock, staffStock);
  const free = await pos.createInvoice('shop', 'owner', 'OWNER', freeInput);
  close(free.grand_total, 0);
  close((await pos.invoiceDetail('shop', free.invoice_id)).items[0].unit_price, 0);
  await assert.rejects(pos.createInvoice('shop', 'staff', 'STAFF', { ...freeInput, clientInvoiceId: randomUUID(), discountValue: 10 }), /discount/);
  await database.execute(
    'UPDATE organization_settings SET allow_staff_discount = 1, staff_discount_limit = 20 WHERE organization_id = ?',
    ['shop']
  );
  const staffBill = { items: [{ productId: product, quantity: 1, expectedPrice: 150, unitPrice: 135 }], discountType: 'PERCENT' };
  const stockBeforeCombinedMarkdown = Number((await pos.product('shop', product)).stock);
  await assert.rejects(pos.createInvoice('shop', 'staff', 'STAFF', { ...staffBill, discountValue: 20 }), /item price and bill discount together/);
  close((await pos.product('shop', product)).stock, stockBeforeCombinedMarkdown);
  const approvedMarkdown = await pos.createInvoice('shop', 'staff', 'STAFF', { ...staffBill, discountValue: 10 });
  close(approvedMarkdown.grand_total, 143.37);
  const stockBefore = Number((await pos.product('shop', product)).stock);
  const raceInput = { clientInvoiceId: randomUUID(), items: [{ productId: product, quantity: 1, unitPrice: 25 }] };
  const concurrent = await Promise.all([pos.createInvoice('shop', 'owner', 'OWNER', raceInput), pos.createInvoice('shop', 'owner', 'OWNER', raceInput)]);
  assert.deepEqual(concurrent[0], concurrent[1]);
  close((await pos.product('shop', product)).stock, stockBefore - 1);
  await assert.rejects(pos.createInvoice('other', 'owner', 'OWNER', raceInput), /no longer available/);
  await pos.deleteProduct('shop', product);
  await assert.rejects(pos.updateProductPrice('shop', 'owner', 'OWNER', product, { sellingPrice: 15, expectedPrice: 150, operationId: randomUUID() }), /not found/);
  assert.equal((await database.execute('PRAGMA foreign_key_check')).rows.length, 0);
  console.log('Editable prices passed: catalogue edits/audit/replay/conflicts/tenant isolation, inclusive/exclusive tax, discount/service charge, zero price, stored receipt/refund price, invoice replay/concurrency and unchanged stock/catalogue rules.');
} finally { client.close(); }
