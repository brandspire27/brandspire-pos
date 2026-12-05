CREATE TABLE IF NOT EXISTS sales_training (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  object_key TEXT NOT NULL UNIQUE,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds BETWEEN 5 AND 1800),
  required INTEGER NOT NULL CHECK (required IN (0, 1)),
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  created_by TEXT NOT NULL REFERENCES user_profiles(firebase_uid),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sales_training_playback (
  partner_id TEXT NOT NULL REFERENCES sales_partners(id),
  training_id TEXT NOT NULL REFERENCES sales_training(id),
  id TEXT NOT NULL UNIQUE,
  opened_at TEXT NOT NULL,
  PRIMARY KEY (partner_id, training_id)
);

CREATE TABLE IF NOT EXISTS sales_training_completion (
  partner_id TEXT NOT NULL REFERENCES sales_partners(id),
  training_id TEXT NOT NULL REFERENCES sales_training(id),
  completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (partner_id, training_id)
);

CREATE TABLE IF NOT EXISTS sales_payout_destinations (
  partner_id TEXT PRIMARY KEY REFERENCES sales_partners(id),
  method TEXT NOT NULL CHECK (method IN ('BANK', 'UPI', 'QR')),
  masked TEXT NOT NULL,
  encrypted_details TEXT NOT NULL,
  version TEXT NOT NULL UNIQUE,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sales_payouts (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES sales_partners(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reference TEXT NOT NULL COLLATE NOCASE UNIQUE,
  destination_version TEXT NOT NULL,
  recorded_by TEXT NOT NULL REFERENCES user_profiles(firebase_uid),
  paid_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sales_payouts_partner_paid ON sales_payouts(partner_id, paid_at DESC);
