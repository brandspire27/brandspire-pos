import type { Transaction } from '@libsql/client';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export function optionalPartnerCode(message: string) {
  return z.string().trim().toUpperCase().regex(/^(?:SP-[0-9A-F]{16})?$/, message).optional();
}

export function createPartnerCode() {
  return `SP-${randomBytes(8).toString('hex').toUpperCase()}`;
}

export const dedicatedSalesAccount = `NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.user_id = p.user_id)
  AND NOT EXISTS (SELECT 1 FROM platform_admins x WHERE x.user_id = p.user_id)
  AND NOT EXISTS (SELECT 1 FROM owner_applications a WHERE a.auth_user_id = p.user_id)`;

export async function findApprovedPartnerCode(tx: Transaction, code: string) {
  const matched = await tx.execute({
    sql: `SELECT p.id, p.user_id, p.phone FROM sales_partners p
          JOIN user_profiles u ON u.firebase_uid = p.user_id
          WHERE p.partner_code = ? AND p.status = 'APPROVED' AND u.disabled = 0
            AND u.email = p.email AND ${dedicatedSalesAccount}`,
    args: [code]
  });
  return matched.rows[0];
}
