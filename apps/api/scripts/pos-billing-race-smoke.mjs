import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

const { PosService } = await import('../dist/pos/pos.service.js');
const client = createClient({ url: 'file::memory:' });
let writer = Promise.resolve();
let beforeNextWrite = null;
let writeGate = null;
const database = {
  execute: (sql, args = []) => client.execute({ sql, args }),
  transaction(work) {
    const beforeWrite = beforeNextWrite;
    beforeNextWrite = null;
    const gate = writeGate;
    if (gate && --gate.remaining === 0) {
      writeGate = null;
      gate.release();
    }
    const next = writer.then(async () => {
      await gate?.ready;
      await beforeWrite?.();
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
const sql = database.execute;
function holdUntilBothDraftsAreRead() {
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  writeGate = { ready, release, remaining: 2 };
}
async function financialState() {
  return {
    rows: (await sql(
      'SELECT (SELECT count(*) FROM invoices) AS invoices, (SELECT count(*) FROM invoice_items) AS items, ' +
      '(SELECT count(*) FROM payments) AS payments, (SELECT count(*) FROM inventory_movements) AS movements, ' +
      '(SELECT count(*) FROM pos_operations) AS operations'
    )).rows,
    stocks: (await sql('SELECT id, stock FROM products ORDER BY id')).rows,
    balances: (await sql('SELECT id, outstanding_balance FROM customers ORDER BY id')).rows
  };
}
async function expectRaceRejected(input, mutation, message, role = 'OWNER') {
  let afterConcurrentChange;
  beforeNextWrite = async () => {
    await mutation();
    afterConcurrentChange = await financialState();
  };
  await assert.rejects(pos.createInvoice('shop', role === 'STAFF' ? 'staff' : 'owner', role, input), message);
  assert.ok(afterConcurrentChange, 'The concurrent change happened after draft reads and before its write lock');
  assert.deepEqual(await financialState(), afterConcurrentChange, 'Rejected draft must not write any financial rows, stock or balance');
}
async function product() {
  return pos.createProduct('shop', 'owner', { name: 'Milk', selling_price: 100, tax_rate: 18, stock: 100 });
}
function invoice(productId, extra = {}) {
  return { clientInvoiceId: randomUUID(), items: [{ productId, quantity: 1, expectedPrice: 100, expectedTax: 18, expectedInclusive: false }], ...extra };
}
const count = async (table, condition, args = []) => Number((await sql('SELECT count(*) AS n FROM ' + table + ' WHERE ' + condition, args)).rows[0].n);

try {
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  for (const id of ['owner', 'staff']) await sql('INSERT INTO user_profiles(firebase_uid,email) VALUES (?,?)', [id, id + '@example.test']);
  for (const id of ['shop', 'other']) {
    await sql('INSERT INTO organizations(id,name,slug,owner_user_id,state) VALUES (?,?,?,?,?)', [id, id, id, 'owner', 'Maharashtra']);
    await sql('INSERT INTO organization_settings(organization_id) VALUES (?)', [id]);
  }

  // Every field used in the bill calculation or saved product snapshot must still
  // match under the write lock, even when a cashier explicitly overrides price.
  for (const [field, changed] of [
    ['selling_price', 110], ['tax_rate', 5], ['tax_inclusive', 1], ['name', 'Changed milk'],
    ['sku', 'NEW-SKU'], ['hsn_sac', '0401'], ['unit', 'litre'], ['active', 0],
    ['deleted_at', '2026-01-01T00:00:00Z']
  ]) {
    const id = await product();
    await expectRaceRejected(
      invoice(id, { items: [{ productId: id, quantity: 1, unitPrice: 80, expectedPrice: 100 }] }),
      () => sql('UPDATE products SET ' + field + ' = ? WHERE id = ?', [changed, id]),
      /Product details changed/
    );
  }

  const stableProduct = await product();
  for (const [field, changed] of [
    ['name', 'Edited name'], ['phone', '919999999999'], ['email', 'edited@example.test'],
    ['address', 'Edited address'], ['state', 'Gujarat'], ['gstin', '27ABCDE1234F1Z5'],
    ['active', 0], ['deleted_at', '2026-01-01T00:00:00Z']
  ]) {
    const id = await pos.createCustomer('shop', 'owner', { name: 'Saved customer', phone: '9876500000', state: 'Maharashtra' });
    await expectRaceRejected(
      invoice(stableProduct, { customerId: id, paymentMethod: 'CREDIT' }),
      () => sql('UPDATE customers SET ' + field + ' = ? WHERE id = ?', [changed, id]),
      /Customer details changed/
    );
  }

  const inlineExisting = await pos.createCustomer('shop', 'owner', { name: 'Asha', phone: '+91 87654-32100', state: 'Maharashtra' });
  const inlineInput = invoice(stableProduct, { customerDetails: { name: 'Asha', phone: '918765432100' } });
  await expectRaceRejected(
    inlineInput,
    () => sql('UPDATE customers SET phone = ? WHERE id = ?', ['918765432101', inlineExisting]),
    /Customer details changed/
  );
  await sql('UPDATE customers SET phone = ? WHERE id = ?', ['+91 87654-32100', inlineExisting]);
  let duplicateCustomer;
  await expectRaceRejected(
    inlineInput,
    async () => { duplicateCustomer = await pos.createCustomer('shop', 'owner', { name: 'Other Asha', phone: '918765432100' }); },
    /Customer details changed/
  );
  await pos.deleteCustomer('shop', duplicateCustomer);

  // Recheck policy and both sides of the place-of-supply tax calculation.
  await expectRaceRejected(
    invoice(stableProduct), () => sql("UPDATE organizations SET state = 'Gujarat' WHERE id = 'shop'"),
    /Billing settings changed/
  );
  await sql("UPDATE organizations SET state = 'Maharashtra' WHERE id = 'shop'");
  await sql("UPDATE organization_settings SET allow_staff_discount = 1, staff_discount_limit = 10 WHERE organization_id = 'shop'");
  await expectRaceRejected(
    invoice(stableProduct, { discountValue: 5 }),
    () => sql("UPDATE organization_settings SET allow_staff_discount = 0 WHERE organization_id = 'shop'"),
    /Billing settings changed/, 'STAFF'
  );
  await sql("UPDATE organization_settings SET negative_stock_enabled = 1 WHERE organization_id = 'shop'");
  await expectRaceRejected(
    invoice(stableProduct, { items: [{ productId: stableProduct, quantity: 101 }] }),
    () => sql("UPDATE organization_settings SET negative_stock_enabled = 0 WHERE organization_id = 'shop'"),
    /Billing settings changed/
  );
  await expectRaceRejected(
    invoice(stableProduct),
    () => sql("UPDATE organization_settings SET invoice_prefix = 'NEW' WHERE organization_id = 'shop'"),
    /Billing settings changed/
  );

  // A rejected draft owns no operation ID. After review the same ID can save at
  // the new price, while a later exact replay returns the original saved result.
  const changedProduct = await product();
  const changedInput = invoice(changedProduct);
  await expectRaceRejected(
    changedInput, () => sql('UPDATE products SET selling_price = 120 WHERE id = ?', [changedProduct]),
    /Product details changed/
  );
  const reviewedInput = { ...changedInput, items: [{ ...changedInput.items[0], expectedPrice: 120 }] };
  const reviewed = await pos.createInvoice('shop', 'owner', 'OWNER', reviewedInput);
  assert.equal(reviewed.grand_total, 141.6);
  await sql('UPDATE products SET selling_price = 130 WHERE id = ?', [changedProduct]);
  assert.deepEqual(await pos.createInvoice('shop', 'owner', 'OWNER', reviewedInput), reviewed);
  assert.equal(Number((await pos.product('shop', changedProduct)).stock), 99);

  // Ordinary stock and balance changes are not stale pricing/identity changes.
  beforeNextWrite = () => sql('UPDATE products SET stock = stock - 1 WHERE id = ?', [stableProduct]);
  const stockSale = await pos.createInvoice('shop', 'owner', 'OWNER', invoice(stableProduct));
  assert.equal(stockSale.grand_total, 118);
  assert.equal(Number((await pos.product('shop', stableProduct)).stock), 98);
  beforeNextWrite = () => sql('UPDATE customers SET outstanding_balance = 50 WHERE id = ?', [inlineExisting]);
  await pos.createInvoice('shop', 'owner', 'OWNER', invoice(stableProduct, { customerId: inlineExisting, paymentMethod: 'CREDIT' }));
  assert.equal(Number((await pos.customer('shop', inlineExisting)).outstanding_balance), 168);

  // Two terminals read "no customer" before either writes. One succeeds; the
  // other must safely retry and use that same customer, never create a duplicate.
  const simultaneous = [0, 1].map(() => invoice(stableProduct, {
    customerDetails: { name: 'New customer', phone: '+91 76543-21000' }, paymentMethod: 'CREDIT'
  }));
  holdUntilBothDraftsAreRead();
  const outcomes = await Promise.allSettled(simultaneous.map(input => pos.createInvoice('shop', 'owner', 'OWNER', input)));
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  const rejectedIndex = outcomes.findIndex(outcome => outcome.status === 'rejected');
  assert.match(outcomes[rejectedIndex].reason.message, /Customer details changed/);
  const retry = await pos.createInvoice('shop', 'owner', 'OWNER', simultaneous[rejectedIndex]);
  const first = outcomes.find(outcome => outcome.status === 'fulfilled').value;
  const [firstDetail, retryDetail] = await Promise.all([pos.invoiceDetail('shop', first.invoice_id), pos.invoiceDetail('shop', retry.invoice_id)]);
  assert.equal(firstDetail.invoice.customer_id, retryDetail.invoice.customer_id);
  assert.equal(await count('customers', 'organization_id = ? AND phone = ?', ['shop', '+917654321000']), 1);
  assert.equal(Number((await pos.customer('shop', firstDetail.invoice.customer_id)).outstanding_balance), 236);

  // Identical concurrent retries including an inline customer still return one
  // result and debit stock exactly once (the conflict recovers the saved invoice).
  const duplicateInput = invoice(stableProduct, { customerDetails: { name: 'Retry customer', phone: '9876512345' } });
  const stockBeforeRetry = Number((await pos.product('shop', stableProduct)).stock);
  holdUntilBothDraftsAreRead();
  const duplicateResults = await Promise.all([0, 1].map(() => pos.createInvoice('shop', 'owner', 'OWNER', duplicateInput)));
  assert.deepEqual(duplicateResults[0], duplicateResults[1]);
  assert.equal(await count('invoices', 'client_invoice_id = ?', [duplicateInput.clientInvoiceId]), 1);
  assert.equal(await count('customers', 'organization_id = ? AND phone = ?', ['shop', '9876512345']), 1);
  assert.equal(Number((await pos.product('shop', stableProduct)).stock), stockBeforeRetry - 1);

  // Customer matching remains scoped to the business, including locked rechecks.
  await pos.createCustomer('other', 'owner', { name: 'Other shop', phone: '9123456789' });
  await pos.createInvoice('shop', 'owner', 'OWNER', invoice(stableProduct, { customerDetails: { name: 'Own shop', phone: '9123456789' } }));
  assert.equal(await count('customers', 'organization_id = ? AND phone = ?', ['shop', '9123456789']), 1);
  assert.equal((await sql('PRAGMA foreign_key_check')).rows.length, 0);
  console.log('Billing races passed: concurrent price/tax/product/customer/policy edits reject atomically; ordinary stock and balances still work; same-phone creation and invoice retries do not duplicate; reviewed retry and tenant isolation verified.');
} finally { client.close(); }
