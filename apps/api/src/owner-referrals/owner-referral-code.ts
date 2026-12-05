import { BadRequestException } from '@nestjs/common';
import type { Transaction } from '@libsql/client';
import { z } from 'zod';

export const optionalOwnerReferralCode = z.string()
  .trim().transform(value => value.toUpperCase())
  .pipe(z.string().regex(/^(?:OWN-[0-9A-F]{12})?$/, 'Enter an Owner referral code in the format shown.'))
  .optional();

export const enabledOwnerOrganization = `o.status = 'ACTIVE' AND EXISTS (
  SELECT 1 FROM organization_members m JOIN user_profiles u ON u.firebase_uid = m.user_id
  WHERE m.organization_id = o.id AND m.user_id = o.owner_user_id
    AND m.role = 'OWNER' AND m.active = 1 AND u.disabled = 0
)`;

export async function lookupOwnerReferralCode(
  tx: Transaction,
  code: string,
  applicant: { userId: string; email: string; phone: string }
) {
  const match = await tx.execute({
    sql: `SELECT o.id, o.owner_user_id, u.email, o.phone, a.phone AS application_phone
          FROM owner_referral_codes c JOIN organizations o ON o.id = c.organization_id
          JOIN user_profiles u ON u.firebase_uid = o.owner_user_id
          LEFT JOIN owner_applications a ON a.auth_user_id = o.owner_user_id
          WHERE c.code = ? AND ${enabledOwnerOrganization}`,
    args: [code]
  });
  const inviter = match.rows[0];
  const isApplicantPhone = (value: unknown) => {
    // Existing records sometimes include the country code and punctuation.
    const digits = typeof value === 'string' ? value.replace(/\D/g, '') : '';
    return (digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits) === applicant.phone;
  };
  if (!inviter || inviter.owner_user_id === applicant.userId ||
      String(inviter.email).toLowerCase() === applicant.email.toLowerCase() ||
      isApplicantPhone(inviter.phone) || isApplicantPhone(inviter.application_phone)) {
    throw new BadRequestException('This Owner referral code is unavailable. Check the code or leave the field blank.');
  }
  return String(inviter.id);
}
