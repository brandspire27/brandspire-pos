const ownerReferralCode = /^OWN-[0-9A-F]{12}$/;

export function normalizeOwnerReferralCode(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function optionalOwnerReferralCode(value: unknown): string | undefined {
  const code = normalizeOwnerReferralCode(value);
  if (!code) return undefined;
  if (!ownerReferralCode.test(code)) {
    throw new Error('Enter the complete Owner referral code beginning with OWN-, or leave this field blank.');
  }
  return code;
}

export function ownerReferralSignupPath(code?: string | null): string {
  return code ? `/auth/signup?${new URLSearchParams({ ref: code })}` : '/auth/signup';
}
