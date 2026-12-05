CREATE TABLE owner_referral_codes (
  organization_id TEXT PRIMARY KEY NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (
    length(code) = 16 AND substr(code, 1, 4) = 'OWN-'
    AND substr(code, 5) NOT GLOB '*[^0-9A-F]*'
  ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE owner_referrals (
  id TEXT PRIMARY KEY NOT NULL,
  application_id TEXT NOT NULL UNIQUE REFERENCES owner_applications(id),
  referrer_organization_id TEXT NOT NULL REFERENCES owner_referral_codes(organization_id),
  referred_organization_id TEXT UNIQUE REFERENCES organizations(id),
  installation_checkout_id TEXT UNIQUE REFERENCES installation_checkout_sessions(id),
  installation_completed_at TEXT,
  installation_completed_by TEXT REFERENCES user_profiles(firebase_uid) ON DELETE SET NULL,
  award_subscription_id TEXT REFERENCES subscriptions(id),
  awarded_at TEXT,
  reward_starts_at TEXT,
  reward_ends_at TEXT,
  previous_access_ends_at TEXT,
  deferred_reason TEXT CHECK (deferred_reason IN (
    'INVITER_INACTIVE', 'INVITER_SUBSCRIPTION_SUSPENDED', 'RECURRING_SUBSCRIPTION'
  )),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (referred_organization_id IS NULL OR referrer_organization_id <> referred_organization_id),
  CHECK ((referred_organization_id IS NULL) = (installation_completed_at IS NULL)),
  CHECK ((installation_checkout_id IS NULL) = (installation_completed_at IS NULL)),
  CHECK (deferred_reason IS NULL OR (installation_completed_at IS NOT NULL AND awarded_at IS NULL)),
  CHECK (
    (awarded_at IS NULL AND award_subscription_id IS NULL AND reward_starts_at IS NULL AND reward_ends_at IS NULL)
    OR (awarded_at IS NOT NULL AND installation_completed_at IS NOT NULL
      AND award_subscription_id IS NOT NULL AND reward_starts_at IS NOT NULL AND reward_ends_at IS NOT NULL)
  )
);

CREATE INDEX owner_referrals_referrer_created_idx ON owner_referrals(referrer_organization_id, created_at DESC);
CREATE INDEX owner_referrals_created_idx ON owner_referrals(created_at DESC);
