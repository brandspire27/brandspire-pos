ALTER TABLE sales_partners ADD COLUMN partner_code TEXT COLLATE NOCASE;
ALTER TABLE sales_partners ADD COLUMN referred_by_partner_id TEXT REFERENCES sales_partners(id)
  CHECK (referred_by_partner_id IS NULL OR referred_by_partner_id <> id);

UPDATE sales_partners SET partner_code = 'SP-' || hex(randomblob(8)) WHERE partner_code IS NULL;
CREATE UNIQUE INDEX sales_partners_code_idx ON sales_partners(partner_code);

ALTER TABLE owner_applications ADD COLUMN installation_partner_id TEXT REFERENCES sales_partners(id);
ALTER TABLE sales_installations ADD COLUMN installer_override_reason TEXT
  CHECK (installer_override_reason IS NULL OR length(trim(installer_override_reason)) BETWEEN 10 AND 240);

CREATE TABLE sales_referral_rewards (
  id TEXT PRIMARY KEY NOT NULL,
  referrer_partner_id TEXT NOT NULL REFERENCES sales_partners(id),
  referred_partner_id TEXT NOT NULL UNIQUE REFERENCES sales_partners(id),
  installation_id TEXT NOT NULL UNIQUE REFERENCES sales_installations(id),
  amount_paise INTEGER NOT NULL CHECK (typeof(amount_paise) = 'integer' AND amount_paise = 10000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  paid_at TEXT,
  payout_id TEXT REFERENCES sales_payouts(id),
  CHECK (referrer_partner_id <> referred_partner_id),
  CHECK ((paid_at IS NULL) = (payout_id IS NULL))
);

CREATE INDEX sales_referral_rewards_referrer_idx ON sales_referral_rewards(referrer_partner_id, paid_at, created_at DESC);
CREATE INDEX sales_referral_rewards_payout_idx ON sales_referral_rewards(payout_id);
CREATE INDEX sales_installations_payout_idx ON sales_installations(payout_id);
