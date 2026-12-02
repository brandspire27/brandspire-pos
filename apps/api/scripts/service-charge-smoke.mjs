import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { applyMigrations } from './db-migrate.mjs';

const { PosService } = await import('../dist/pos/pos.service.js');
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
const pos = new PosService(database);
const close = (actual, expected) => assert.ok(Math.abs(Number(actual) - expected) < 1e-8, `${actual} != ${expected}`);
const owner = 'service-charge-test-owner';
async function fixture({ price = 100, tax = 18, inclusive = false, customerState } = {}) {
  const org = randomUUID(), product = randomUUID(), customer = customerState ? randomUUID() : undefined;
  await database.execute('INSERT INTO organizations(id, name, slug, owner_user_id, state) VALUES (?, ?, ?, ?, ?)', [org, 'Service charge test', org, owner, 'Maharashtra']);
  await database.execute('INSERT INTO organization_settings(organization_id) VALUES (?)', [org]);
  await database.execute('INSERT INTO products(id, organization_id, name, selling_price, tax_rate, tax_inclusive, stock) VALUES (?, ?, ?, ?, ?, ?, ?)', [product, org, 'Test item', price, tax, inclusive ? 1 : 0, 100]);
  if (customer) await database.execute('INSERT INTO customers(id, organization_id, name, state) VALUES (?, ?, ?, ?)', [customer, org, 'Test customer', customerState]);
  return { org, product, customer, input: { items: [{ productId: product, quantity: 2 }], ...(customer ? { customerId: customer } : {}) } };
}
async function details(org, id) { return pos.invoiceDetail(org, id); }
async function refund(org, id, item, quantity) {
  return pos.issueCreditNote(org, owner, id, { operationId: randomUUID(), reason: 'Customer return', refundMethod: 'CASH', items: [{ invoice_item_id: item, quantity }] });
}

async function checkExistingRefundMigration() {
  const legacy = createClient({ url: 'file::memory:' });
  try {
    await legacy.execute('PRAGMA foreign_keys = ON');
    const directory = new URL('../migrations/', import.meta.url);
    for (const name of (await readdir(directory)).filter(name => /^\d+_.*\.sql$/.test(name) && name < '0011').sort()) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) await legacy.execute(statement);
    }
    const legacyPos = new PosService({ execute: (sql, args = []) => legacy.execute({ sql, args }) });
    assert.equal((await legacyPos.billingPolicy('legacy-org')).serviceCharges, false, 'Capability must be false before migration');
    await legacy.execute("INSERT INTO user_profiles(firebase_uid, email) VALUES ('legacy-owner', 'legacy@example.test')");
    await legacy.execute("INSERT INTO organizations(id, name, slug, owner_user_id) VALUES ('legacy-org', 'Legacy', 'legacy', 'legacy-owner')");
    await legacy.execute("INSERT INTO invoices(id, organization_id, invoice_number, created_by, created_by_role, status, payment_status, grand_total, amount_paid, credited_amount) VALUES ('legacy-invoice', 'legacy-org', 'OLD-1', 'legacy-owner', 'OWNER', 'REFUNDED', 'REFUNDED', 100, 100, 100)");
    await legacy.execute("INSERT INTO invoice_items(id, organization_id, invoice_id, product_name_snapshot, unit_snapshot, quantity, unit_price, tax_rate, tax_inclusive, taxable_amount, line_total) VALUES ('legacy-item', 'legacy-org', 'legacy-invoice', 'Old item', 'pcs', 1, 100, 0, 0, 100, 100)");
    await legacy.execute("INSERT INTO credit_notes(id, organization_id, invoice_id, credit_note_number, reason, refund_method, taxable_amount, total_amount, created_by) VALUES ('legacy-note', 'legacy-org', 'legacy-invoice', 'CN-OLD-1', 'Return', 'CASH', 100, 100, 'legacy-owner')");
    await legacy.execute("INSERT INTO credit_note_items(id, organization_id, credit_note_id, invoice_item_id, product_name_snapshot, quantity, unit_credit, taxable_amount, line_total) VALUES ('legacy-return', 'legacy-org', 'legacy-note', 'legacy-item', 'Old item', 1, 100, 100, 100)");
    const original = (await legacy.execute('SELECT * FROM credit_note_items')).rows[0];
    const tx = await legacy.transaction('write');
    try {
      const migration = await readFile(new URL('0011_optional_service_charge.sql', directory), 'utf8');
      for (const statement of migration.split(';').map(value => value.trim()).filter(Boolean)) await tx.execute(statement);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    } finally { tx.close(); }
    assert.deepEqual((await legacy.execute('SELECT * FROM credit_note_items')).rows[0], original);
    close((await legacy.execute('SELECT service_charge FROM invoices')).rows[0].service_charge, 0);
    close((await legacy.execute('SELECT SUM(gross) AS gross FROM pos_sales_line_events')).rows[0].gross, 0);
    assert.equal((await legacy.execute('PRAGMA foreign_key_check')).rows.length, 0);
    assert.equal((await legacyPos.billingPolicy('legacy-org')).serviceCharges, true);
  } finally { legacy.close(); }
}

try {
  await checkExistingRefundMigration();
  await applyMigrations(client, fileURLToPath(new URL('../migrations', import.meta.url)));
  await database.execute('INSERT INTO user_profiles(firebase_uid, email) VALUES (?, ?)', [owner, 'service-charge@example.test']);

  const base = await fixture();
  assert.equal((await pos.billingPolicy(base.org)).serviceCharges, true);
  const oldBill = await pos.createInvoice(base.org, owner, 'OWNER', base.input);
  const oldDetail = await details(base.org, oldBill.invoice_id);
  close(oldBill.grand_total, 236);
  close(oldDetail.invoice.service_charge, 0);
  close(oldDetail.invoice.service_charge_tax_rate, 0);

  for (const value of [-1, NaN, Infinity, -Infinity, '10', null, Number.MAX_VALUE]) {
    await assert.rejects(pos.createInvoice(base.org, owner, 'OWNER', { ...base.input, serviceCharge: value }));
  }
  for (const value of [-1, 101, NaN, Infinity]) {
    await assert.rejects(pos.createInvoice(base.org, owner, 'OWNER', { ...base.input, serviceChargeTaxRate: value }));
  }

  const charged = await fixture();
  const input = { ...charged.input, clientInvoiceId: randomUUID(), discountType: 'PERCENT', discountValue: 10, serviceCharge: 50, serviceChargeTaxRate: 18 };
  const saved = await pos.createInvoice(charged.org, owner, 'OWNER', input);
  const duplicate = await pos.createInvoice(charged.org, owner, 'OWNER', input);
  assert.deepEqual(duplicate, saved, 'Sync retries must return the same stored charge');
  const detail = await details(charged.org, saved.invoice_id);
  close(detail.invoice.subtotal, 200);
  close(detail.invoice.discount_amount, 20);
  close(detail.invoice.service_charge, 50);
  close(detail.invoice.taxable_amount, 230);
  close(detail.invoice.service_charge_cgst, 4.5);
  close(detail.invoice.service_charge_sgst, 4.5);
  close(detail.invoice.cgst, 20.7);
  close(saved.grand_total, 271.4);
  close(detail.invoice.amount_paid, 271.4);
  close(detail.invoice.amount_due, 0);
  assert.equal(detail.items.length, 1, 'Charges must not create stock items');
  close((await pos.listInvoices(charged.org))[0].service_charge, 50);
  close((await pos.eligibleReturnInvoices(charged.org))[0].service_charge, 50);
  const gst = await pos.gstReport(charged.org, '2000-01-01', '2100-01-01');
  close(gst.summary.taxableSales, 230);
  close(gst.summary.totalTax, 41.4);
  close(gst.rateBreakdown.reduce((sum, rate) => sum + Number(rate.taxable), 0), 230);
  close(gst.rateBreakdown.reduce((sum, rate) => sum + Number(rate.totalTax), 0), 41.4);
  const first = await refund(charged.org, saved.invoice_id, detail.items[0].id, 1);
  close(first.total_amount, 135.7);
  close(first.service_charge, 25);
  close(first.service_charge_tax, 4.5);
  const last = await refund(charged.org, saved.invoice_id, detail.items[0].id, 1);
  close(last.total_amount, 135.7);
  const refunded = await details(charged.org, saved.invoice_id);
  assert.equal(refunded.invoice.status, 'REFUNDED');
  close(refunded.invoice.credited_amount, 271.4);
  const afterGst = await pos.gstReport(charged.org, '2000-01-01', '2100-01-01');
  close(afterGst.summary.grossSales, 0);
  close(afterGst.summary.taxableSales, 0);
  close(afterGst.summary.totalTax, 0);
  close(afterGst.rateBreakdown.reduce((sum, rate) => sum + Number(rate.taxable), 0), 0);
  close((await database.execute('SELECT stock FROM products WHERE id = ?', [charged.product])).rows[0].stock, 100);
  await assert.rejects(refund(charged.org, saved.invoice_id, detail.items[0].id, 1));

  const interstate = await fixture({ price: 118, inclusive: true, customerState: 'Karnataka' });
  const due = await pos.createInvoice(interstate.org, owner, 'OWNER', { ...interstate.input, serviceCharge: 20, serviceChargeTaxRate: 5, paymentMethod: 'CREDIT' });
  const dueDetail = await details(interstate.org, due.invoice_id);
  close(due.grand_total, 257);
  close(dueDetail.invoice.service_charge_igst, 1);
  close(dueDetail.invoice.cgst, 0);
  close(dueDetail.invoice.igst, 37);
  close(dueDetail.invoice.amount_due, 257);
  close((await pos.customer(interstate.org, interstate.customer)).outstanding_balance, 257);
  await pos.issuePayment(interstate.org, owner, due.invoice_id, { operationId: randomUUID(), amount: 257, method: 'CASH' });
  close((await pos.customer(interstate.org, interstate.customer)).outstanding_balance, 0);

  const untaxed = await fixture({ tax: 0 });
  const untaxedBill = await pos.createInvoice(untaxed.org, owner, 'OWNER', { ...untaxed.input, serviceCharge: 5.129 });
  close(untaxedBill.service_charge, 5.13);
  close(untaxedBill.grand_total, 205.13);

  await assert.rejects(pos.createInvoice(untaxed.org, owner, 'OWNER', { ...untaxed.input, serviceCharge: 20, amountPaid: 221 }));

  const free = await fixture();
  const freeBill = await pos.createInvoice(free.org, owner, 'OWNER', { ...free.input, discountValue: 100, serviceCharge: 10, serviceChargeTaxRate: 18 });
  const freeDetail = await details(free.org, freeBill.invoice_id);
  close(freeBill.grand_total, 11.8);
  close(freeDetail.items[0].line_total, 0);
  close((await refund(free.org, freeBill.invoice_id, freeDetail.items[0].id, 1)).total_amount, 5.9);
  close((await refund(free.org, freeBill.invoice_id, freeDetail.items[0].id, 1)).total_amount, 5.9);
  assert.equal((await details(free.org, freeBill.invoice_id)).invoice.status, 'REFUNDED');

  const rounding = await fixture({ price: 0.33, tax: 5 });
  const roundedBill = await pos.createInvoice(rounding.org, owner, 'OWNER', { ...rounding.input, items: [{ productId: rounding.product, quantity: 3 }], serviceCharge: 0.11, serviceChargeTaxRate: 18 });
  const roundDetail = await details(rounding.org, roundedBill.invoice_id);
  const returns = [];
  for (let i = 0; i < 3; i++) returns.push(await refund(rounding.org, roundedBill.invoice_id, roundDetail.items[0].id, 1));
  close(returns.reduce((sum, item) => sum + item.total_amount, 0), roundedBill.grand_total);
  close(returns.reduce((sum, item) => sum + item.service_charge, 0), 0.11);

  const foreignKeyCheck = await client.execute('PRAGMA foreign_key_check');
  assert.equal(foreignKeyCheck.rows.length, 0);
  console.log('Service charge smoke test passed (defaults, validation, GST, sync retries, receipts, dues, returns, and rounding).');
} finally {
  client.close();
}
