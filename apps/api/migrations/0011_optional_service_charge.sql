ALTER TABLE invoices ADD COLUMN service_charge REAL NOT NULL DEFAULT 0 CHECK (service_charge >= 0);
ALTER TABLE invoices ADD COLUMN service_charge_tax_rate REAL NOT NULL DEFAULT 0 CHECK (service_charge_tax_rate BETWEEN 0 AND 100);
ALTER TABLE invoices ADD COLUMN service_charge_cgst REAL NOT NULL DEFAULT 0 CHECK (service_charge_cgst >= 0);
ALTER TABLE invoices ADD COLUMN service_charge_sgst REAL NOT NULL DEFAULT 0 CHECK (service_charge_sgst >= 0);
ALTER TABLE invoices ADD COLUMN service_charge_igst REAL NOT NULL DEFAULT 0 CHECK (service_charge_igst >= 0);
ALTER TABLE credit_notes ADD COLUMN service_charge REAL NOT NULL DEFAULT 0 CHECK (service_charge >= 0);
ALTER TABLE credit_notes ADD COLUMN service_charge_tax_rate REAL NOT NULL DEFAULT 0 CHECK (service_charge_tax_rate BETWEEN 0 AND 100);
ALTER TABLE credit_notes ADD COLUMN service_charge_cgst REAL NOT NULL DEFAULT 0 CHECK (service_charge_cgst >= 0);
ALTER TABLE credit_notes ADD COLUMN service_charge_sgst REAL NOT NULL DEFAULT 0 CHECK (service_charge_sgst >= 0);
ALTER TABLE credit_notes ADD COLUMN service_charge_igst REAL NOT NULL DEFAULT 0 CHECK (service_charge_igst >= 0);

-- Free or fully discounted goods can still have a refundable service charge.
-- Preserve their returned quantities and stock movements on zero-value item lines.
DROP VIEW pos_sales_line_events;
CREATE TABLE credit_note_items_service_charge (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL,
  credit_note_id TEXT NOT NULL,
  invoice_item_id TEXT NOT NULL,
  product_id TEXT,
  product_name_snapshot TEXT NOT NULL,
  quantity REAL NOT NULL CHECK (quantity > 0),
  unit_credit REAL NOT NULL CHECK (unit_credit >= 0),
  taxable_amount REAL NOT NULL DEFAULT 0,
  cgst REAL NOT NULL DEFAULT 0,
  sgst REAL NOT NULL DEFAULT 0,
  igst REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL CHECK (line_total >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (organization_id, credit_note_id) REFERENCES credit_notes(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, invoice_item_id) REFERENCES invoice_items(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id)
);
INSERT INTO credit_note_items_service_charge SELECT * FROM credit_note_items;
DROP TABLE credit_note_items;
ALTER TABLE credit_note_items_service_charge RENAME TO credit_note_items;

CREATE VIEW pos_sales_line_events AS
SELECT ii.organization_id, ii.invoice_id, i.invoice_date AS event_date,
  ii.product_id, ii.product_name_snapshot AS name, ii.tax_rate AS rate,
  ii.quantity, ii.line_total AS gross, ii.taxable_amount AS taxable, ii.cgst, ii.sgst, ii.igst
FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id AND i.organization_id = ii.organization_id
WHERE i.status != 'CANCELLED'
UNION ALL
SELECT cni.organization_id, cn.invoice_id, cn.created_at,
  cni.product_id, cni.product_name_snapshot, ii.tax_rate,
  -cni.quantity, -cni.line_total, -cni.taxable_amount, -cni.cgst, -cni.sgst, -cni.igst
FROM credit_note_items cni
JOIN credit_notes cn ON cn.id = cni.credit_note_id AND cn.organization_id = cni.organization_id
JOIN invoice_items ii ON ii.id = cni.invoice_item_id AND ii.organization_id = cni.organization_id
WHERE cn.status = 'ISSUED';

CREATE VIEW pos_service_charge_events AS
SELECT organization_id, id AS invoice_id, invoice_date AS event_date, service_charge_tax_rate AS rate,
  service_charge AS taxable, service_charge_cgst AS cgst, service_charge_sgst AS sgst, service_charge_igst AS igst,
  service_charge + service_charge_cgst + service_charge_sgst + service_charge_igst AS gross
FROM invoices WHERE status != 'CANCELLED' AND service_charge > 0
UNION ALL
SELECT organization_id, invoice_id, created_at, service_charge_tax_rate,
  -service_charge, -service_charge_cgst, -service_charge_sgst, -service_charge_igst,
  -(service_charge + service_charge_cgst + service_charge_sgst + service_charge_igst)
FROM credit_notes WHERE status = 'ISSUED' AND service_charge > 0;
