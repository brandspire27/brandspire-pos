CREATE TABLE sales_partners (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES user_profiles(firebase_uid),
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED')),
  note TEXT,
  reviewed_at TEXT,
  reviewed_by TEXT REFERENCES user_profiles(firebase_uid) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX sales_partners_status_idx ON sales_partners(status, created_at DESC);

CREATE TABLE sales_installations (
  id TEXT PRIMARY KEY NOT NULL,
  partner_id TEXT NOT NULL REFERENCES sales_partners(id),
  organization_id TEXT NOT NULL UNIQUE REFERENCES organizations(id),
  commission_paise INTEGER NOT NULL CHECK (typeof(commission_paise) = 'integer' AND commission_paise > 0),
  reference TEXT NOT NULL CHECK (length(trim(reference)) BETWEEN 3 AND 240),
  checkout_id TEXT UNIQUE REFERENCES installation_checkout_sessions(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT REFERENCES user_profiles(firebase_uid) ON DELETE SET NULL,
  paid_at TEXT,
  payout_id TEXT,
  CHECK ((paid_at IS NULL) = (payout_id IS NULL))
);
CREATE INDEX sales_installations_partner_idx ON sales_installations(partner_id, created_at DESC);
