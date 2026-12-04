import { ForbiddenException } from '@nestjs/common';
import type { TursoService } from '../database/turso.service';

type Subscription = {
  status?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  grace_ends_at?: unknown;
};

export function isActiveSubscription(current: Subscription | undefined, now = Date.now()): boolean {
  if (!current || !['TRIAL', 'ACTIVE', 'GRACE_PERIOD'].includes(String(current.status))) return false;
  const expiry = current.status === 'GRACE_PERIOD' ? current.grace_ends_at ?? current.ends_at : current.ends_at;
  if (typeof expiry !== 'string' || !(Date.parse(expiry) > now)) return false;
  // Old imported rows may lack a start, but a supplied start must have arrived.
  return current.starts_at == null ||
    (typeof current.starts_at === 'string' && Date.parse(current.starts_at) <= now);
}

export async function assertActiveSubscription(database: TursoService, organizationId: string): Promise<void> {
  const result = await database.execute(
    'SELECT status, starts_at, ends_at, grace_ends_at FROM subscriptions WHERE organization_id = ? ORDER BY created_at DESC LIMIT 1',
    [organizationId]
  );
  if (!isActiveSubscription(result.rows[0] as Subscription | undefined)) {
    throw new ForbiddenException('Subscription expired or inactive. Renew to make changes. Existing records and pending device bills are retained.');
  }
}
