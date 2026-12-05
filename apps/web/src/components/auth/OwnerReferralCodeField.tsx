'use client';

import { useSearchParams } from 'next/navigation';
import { normalizeOwnerReferralCode } from '@/lib/owner-referral-code';

export function OwnerReferralInput({ code = '' }: { code?: string }) {
  return <div className="field full">
    <label htmlFor="ownerReferralCode">Owner referral code <span className="muted">(optional)</span></label>
    <input
      className="input"
      id="ownerReferralCode"
      name="ownerReferralCode"
      autoComplete="off"
      autoCapitalize="characters"
      spellCheck={false}
      maxLength={16}
      placeholder="OWN-XXXXXXXXXXXX"
      defaultValue={code}
      aria-describedby="owner-referral-code-hint"
    />
    <small id="owner-referral-code-hint">If a shop owner invited you, enter their code. They earn a free month after your installation and payment are verified.</small>
  </div>;
}

export default function OwnerReferralCodeField() {
  const params = useSearchParams();
  const code = normalizeOwnerReferralCode(params.get('ref')).slice(0, 64);
  return <OwnerReferralInput key={code} code={code} />;
}
