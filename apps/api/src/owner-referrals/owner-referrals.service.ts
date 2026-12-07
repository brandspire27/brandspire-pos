import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Row, Transaction } from '@libsql/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getRuntimeConfig } from '../config/runtime-config';
import { TursoService } from '../database/turso.service';
import { paymentEnvironmentAllowed } from '../payments/cashfree-integrity';
import { addBillingPeriod } from '../payments/cashfree-orders.service';
import { enabledOwnerOrganization } from './owner-referral-code';

const completionSchema = z.strictObject({ installationComplete: z.literal(true) });
const adminFilterSchema = z.object({
  search: z.string().trim().max(120).default(''),
  status: z.enum(['ALL', 'PENDING', 'AWARDED', 'DEFERRED', 'REJECTED']).default('ALL')
});
const statusColumn = `CASE
  WHEN r.awarded_at IS NOT NULL THEN 'AWARDED'
  WHEN a.status = 'REJECTED' THEN 'REJECTED'
  WHEN r.installation_completed_at IS NOT NULL THEN 'DEFERRED'
  ELSE 'PENDING' END`;

const claimSources = `FROM owner_referrals r JOIN owner_applications a ON a.id = r.application_id
  JOIN owner_referral_codes c ON c.organization_id = r.referrer_organization_id
  JOIN organizations inviter ON inviter.id = r.referrer_organization_id
  JOIN user_profiles inviter_profile ON inviter_profile.firebase_uid = inviter.owner_user_id
  LEFT JOIN owner_applications inviter_application ON inviter_application.auth_user_id = inviter.owner_user_id`;
const referrerOwner = 'COALESCE(inviter_application.owner_name, inviter_profile.display_name)';
const searchColumns = ['c.code', 'inviter.name', referrerOwner, 'a.business_name', 'a.owner_name', 'a.email', 'a.phone'];

// The checkout row is the persisted result of server-side Cashfree verification
// or Admin cash collection. The read and completion use the same eligibility.
const evidence = `WITH claims AS (
  SELECT r.*, c.code, a.status AS application_status, a.owner_name AS referred_owner_name,
    a.business_name AS referred_business_name, a.email AS referred_owner_email, a.phone AS referred_owner_phone,
    a.installation_payment_method, inviter.name AS referrer_business_name,
    ${referrerOwner} AS referrer_owner_name,
    (SELECT o.id FROM organizations o
     WHERE o.owner_user_id = a.auth_user_id AND o.id <> r.referrer_organization_id
       AND (r.referred_organization_id IS NULL OR o.id = r.referred_organization_id)
       AND ${enabledOwnerOrganization}
     ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS approved_organization_id,
    (SELECT s.id FROM installation_checkout_sessions s WHERE s.application_id = a.id
       AND (r.installation_checkout_id IS NULL OR s.id = r.installation_checkout_id)
       AND a.installation_package_code IS NOT NULL AND s.amount = a.installation_amount AND s.currency = 'INR'
       AND ((a.installation_payment_method = 'CASHFREE' AND s.provider = 'CASHFREE_PG' AND s.status = 'PAID'
          AND length(trim(s.provider_order_id)) > 0 AND length(trim(s.provider_payment_id)) > 0
          AND julianday(s.paid_at) IS NOT NULL AND json_extract(s.metadata, '$.mode') = ?)
         OR (a.installation_payment_method = 'CASH_ON_INSTALLATION' AND s.provider = 'CASH_ON_INSTALLATION'
          AND s.status = 'COLLECTED' AND julianday(s.collected_at) IS NOT NULL AND s.collected_by IS NOT NULL))
     ORDER BY s.created_at DESC, s.id DESC LIMIT 1) AS verified_checkout_id,
    (SELECT s.status FROM installation_checkout_sessions s WHERE s.application_id = a.id
     ORDER BY s.created_at DESC, s.id DESC LIMIT 1) AS checkout_status,
    ${statusColumn} AS status
  ${claimSources}`;
const evidenceResult = `)
  SELECT claims.*, checkout.status AS verified_checkout_status,
    COALESCE(checkout.paid_at, checkout.collected_at) AS payment_verified_at
  FROM claims LEFT JOIN installation_checkout_sessions checkout ON checkout.id = claims.verified_checkout_id`;

const nullableText = (value: unknown) => typeof value === 'string' ? value : null;

function ownerItem(row: Row) {
  return {
    id: String(row.id),
    status: String(row.status),
    submittedAt: String(row.created_at),
    awardedAt: nullableText(row.awarded_at),
    rewardStartsAt: nullableText(row.reward_starts_at),
    rewardEndsAt: nullableText(row.reward_ends_at)
  };
}

function canComplete(row: Row) {
  return row.application_status === 'APPROVED' && row.approved_organization_id != null && row.verified_checkout_id != null;
}

function completionResult(row: Row) {
  const { id, awardedAt, rewardStartsAt, rewardEndsAt } = ownerItem(row);
  return {
    id, status: awardedAt ? 'AWARDED' : 'DEFERRED', awardedAt, rewardStartsAt, rewardEndsAt,
    installationCompletedAt: nullableText(row.installation_completed_at),
    deferredReason: nullableText(row.deferred_reason)
  };
}

function summarize(rows: Row[]) {
  const count = (status: string) => Number(rows.find(row => row.status === status)?.count ?? 0);
  return {
    invitedCount: rows.reduce((count, row) => count + Number(row.count), 0),
    pendingCount: count('PENDING'),
    awardedCount: count('AWARDED'),
    deferredCount: count('DEFERRED'),
    rejectedCount: count('REJECTED')
  };
}

function acceptedCashfreeMode() {
  const mode = getRuntimeConfig().cashfreeEnv;
  return paymentEnvironmentAllowed(mode) ? mode : null;
}

export function addOwnerReferralMonth(start: Date): Date {
  return new Date(addBillingPeriod(start, 'MONTHLY'));
}

@Injectable()
export class OwnerReferralService {
  constructor(private readonly database: TursoService) {}

  async owner(organizationId: string, ownerUserId: string) {
    const membership = (await this.database.execute(
      `SELECT c.code, (${enabledOwnerOrganization}) AS shareable FROM organizations o
       LEFT JOIN owner_referral_codes c ON c.organization_id = o.id
       WHERE o.id = ? AND o.owner_user_id = ? AND o.status IN ('ACTIVE', 'SUSPENDED')
         AND EXISTS (SELECT 1 FROM organization_members m JOIN user_profiles u ON u.firebase_uid = m.user_id
           WHERE m.organization_id = o.id AND m.user_id = o.owner_user_id AND m.role = 'OWNER'
             AND m.active = 1 AND u.disabled = 0)`,
      [organizationId, ownerUserId]
    )).rows[0];
    if (!membership) throw new ForbiddenException('Owner access is required.');
    const shareable = Boolean(membership.shareable);
    let code = nullableText(membership.code);
    if (shareable && !code) {
      await this.database.execute(
        `INSERT INTO owner_referral_codes (organization_id, code)
         SELECT o.id, ? FROM organizations o WHERE o.id = ? AND o.owner_user_id = ? AND ${enabledOwnerOrganization}
         ON CONFLICT DO NOTHING`,
        [`OWN-${randomBytes(6).toString('hex').toUpperCase()}`, organizationId, ownerUserId]
      );
      code = nullableText((await this.database.execute(
        'SELECT code FROM owner_referral_codes WHERE organization_id = ?', [organizationId]
      )).rows[0]?.code);
    }
    const [counts, items] = await Promise.all([
      this.counts(organizationId),
      this.database.execute(
        `SELECT r.*, ${statusColumn} AS status FROM owner_referrals r JOIN owner_applications a ON a.id = r.application_id
         WHERE r.referrer_organization_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 50`, [organizationId]
      )
    ]);
    return { code, shareable: shareable && !!code, summary: summarize(counts.rows), items: items.rows.map(ownerItem) };
  }

  private counts(organizationId?: string) {
    return this.database.execute(
      `SELECT ${statusColumn} AS status, COUNT(*) AS count
       FROM owner_referrals r JOIN owner_applications a ON a.id = r.application_id
       ${organizationId == null ? '' : 'WHERE r.referrer_organization_id = ?'} GROUP BY 1`,
      organizationId == null ? [] : [organizationId]
    );
  }

  async admin(requestedPage?: string, search?: string, status?: string) {
    const filter = adminFilterSchema.safeParse({ search, status });
    if (!filter.success) throw new BadRequestException('Choose a valid referral status and use up to 120 search characters.');
    const conditions: string[] = [];
    const args: string[] = [];
    if (filter.data.search) {
      conditions.push(`(${searchColumns.map(column => `INSTR(LOWER(${column}), LOWER(?)) > 0`).join(' OR ')})`);
      args.push(...searchColumns.map(() => filter.data.search));
    }
    if (filter.data.status !== 'ALL') {
      conditions.push(`(${statusColumn}) = ?`);
      args.push(filter.data.status);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const [counts, matched] = await Promise.all([
      this.counts(),
      where ? this.database.execute(`SELECT COUNT(*) AS count ${claimSources}${where}`, args) : null
    ]);
    const summary = summarize(counts.rows);
    const matchedCount = matched ? Number(matched.rows[0]?.count ?? 0) : summary.invitedCount;
    const pageSize = 50;
    const lastPage = Math.max(1, Math.ceil(matchedCount / pageSize));
    const page = /^\d{1,10}$/.test(requestedPage ?? '') ? Math.min(lastPage, Math.max(1, Number(requestedPage))) : 1;
    const result = await this.database.execute(
      `${evidence}${where}${evidenceResult}
       ORDER BY CASE claims.status WHEN 'DEFERRED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END,
         claims.created_at DESC, claims.id DESC LIMIT ? OFFSET ?`, [acceptedCashfreeMode(), ...args, pageSize, (page - 1) * pageSize]
    );
    const items = result.rows.map(row => ({
      ...ownerItem(row),
      code: String(row.code),
      referrerOrganizationId: String(row.referrer_organization_id),
      referrerBusinessName: String(row.referrer_business_name),
      referrerOwnerName: nullableText(row.referrer_owner_name),
      referredOrganizationId: nullableText(row.referred_organization_id ?? row.approved_organization_id),
      referredBusinessName: String(row.referred_business_name),
      referredOwnerName: String(row.referred_owner_name),
      referredOwnerEmail: String(row.referred_owner_email),
      referredOwnerPhone: String(row.referred_owner_phone),
      applicationStatus: String(row.application_status),
      installationPaymentMethod: nullableText(row.installation_payment_method),
      installationPaymentStatus: nullableText(row.verified_checkout_status) ??
        (['PAID', 'COLLECTED'].includes(String(row.checkout_status)) ? 'UNVERIFIED' : nullableText(row.checkout_status)),
      installationPaymentVerifiedAt: nullableText(row.payment_verified_at),
      readyToComplete: row.awarded_at == null && canComplete(row),
      installationCompletedAt: nullableText(row.installation_completed_at),
      previousAccessEndsAt: nullableText(row.previous_access_ends_at),
      deferredReason: nullableText(row.deferred_reason)
    }));
    return { summary, items, page, pageSize, matchedCount };
  }

  async complete(id: string, adminUserId: string, body: unknown) {
    if (!completionSchema.safeParse(body).success) {
      throw new BadRequestException('Confirm that installation is fully complete before recording the referral.');
    }
    return this.database.transaction(async tx => {
      // Verify the Admin and both payment and ownership evidence under the same write lock.
      const actor = await tx.execute({
        sql: `SELECT 1 FROM platform_admins p JOIN user_profiles u ON u.firebase_uid = p.user_id
              WHERE p.user_id = ? AND p.active = 1 AND u.disabled = 0`, args: [adminUserId]
      });
      if (!actor.rows.length) throw new ForbiddenException('Admin access is required.');
      const claim = (await tx.execute({
        sql: `${evidence} WHERE r.id = ?${evidenceResult}`, args: [acceptedCashfreeMode(), id]
      })).rows[0];
      if (!claim) throw new NotFoundException('Owner referral not found.');
      if (claim.awarded_at) return completionResult(claim);
      if (!canComplete(claim)) {
        throw new ConflictException('The referred shop must be approved, active, and have a verified installation payment.');
      }
      const now = new Date();
      const nowIso = now.toISOString();
      const referrerId = String(claim.referrer_organization_id);
      if (claim.installation_completed_at == null) {
        await tx.execute({
          sql: `UPDATE owner_referrals SET referred_organization_id = ?, installation_checkout_id = ?,
                 installation_completed_at = ?, installation_completed_by = ? WHERE id = ?`,
          args: [claim.approved_organization_id, claim.verified_checkout_id, nowIso, adminUserId, id]
        });
        await this.audit(tx, referrerId, adminUserId, 'OWNER_REFERRAL_INSTALLATION_COMPLETED', id, {
          referredOrganizationId: claim.approved_organization_id, checkoutSessionId: claim.verified_checkout_id
        });
      }
      const inviter = (await tx.execute({
        sql: `SELECT 1 FROM organizations o WHERE o.id = ? AND ${enabledOwnerOrganization}`, args: [referrerId]
      })).rows[0];
      const subscription = inviter ? (await tx.execute({
        sql: `SELECT id, status, starts_at, ends_at, grace_ends_at, provider, provider_subscription_id, next_charge_at
              FROM subscriptions WHERE organization_id = ? ORDER BY created_at DESC LIMIT 1`,
        args: [referrerId]
      })).rows[0] : undefined;
      const recurring = subscription && (subscription.provider_subscription_id || subscription.next_charge_at);
      const deferredReason = !inviter ? 'INVITER_INACTIVE'
        : subscription?.status === 'SUSPENDED' ? 'INVITER_SUBSCRIPTION_SUSPENDED'
        : recurring ? 'RECURRING_SUBSCRIPTION' : null;
      if (deferredReason) {
        if (deferredReason !== claim.deferred_reason) {
          await tx.execute({
            sql: 'UPDATE owner_referrals SET deferred_reason = ? WHERE id = ?',
            args: [deferredReason, id]
          });
          await this.audit(tx, referrerId, adminUserId, 'OWNER_REFERRAL_REWARD_DEFERRED', id, { reason: deferredReason });
        }
      } else {
        await this.award(tx, subscription, { id, referrerId, adminUserId, now });
      }
      const completed = (await tx.execute({ sql: 'SELECT * FROM owner_referrals WHERE id = ?', args: [id] })).rows[0];
      return completionResult(completed);
    });
  }

  private async award(tx: Transaction, subscription: Row | undefined, reward: { id: string; referrerId: string; adminUserId: string; now: Date }) {
    const { id, referrerId, adminUserId, now } = reward;
    const nowIso = now.toISOString();
    const paidEnd = nullableText(subscription?.ends_at);
    const graceEnd = subscription?.status === 'GRACE_PERIOD' ? nullableText(subscription.grace_ends_at) : null;
    const previousAccessEndsAt = graceEnd && Date.parse(graceEnd) > (Date.parse(paidEnd ?? '') || 0) ? graceEnd : paidEnd;
    const previous = Date.parse(previousAccessEndsAt ?? '');
    const start = new Date(Math.max(now.getTime(), Number.isFinite(previous) ? previous : 0));
    const endsAt = addOwnerReferralMonth(start).toISOString();
    const subscriptionId = String(subscription?.id ?? randomUUID());
    if (subscription) {
      const stillActive = ['TRIAL', 'ACTIVE', 'GRACE_PERIOD'].includes(String(subscription.status)) && previous > now.getTime();
      await tx.execute({
        sql: `UPDATE subscriptions SET status = ?, starts_at = ?, ends_at = ?, grace_ends_at = NULL, updated_at = ?
              WHERE id = ? AND organization_id = ?`,
        args: [stillActive && subscription.status === 'TRIAL' ? 'TRIAL' : 'ACTIVE',
          stillActive ? nullableText(subscription.starts_at) ?? nowIso : nowIso, endsAt, nowIso, subscriptionId, referrerId]
      });
    } else {
      await tx.execute({
        sql: `INSERT INTO subscriptions(id, organization_id, status, starts_at, ends_at, approved_by, approved_at)
              VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?)`,
        args: [subscriptionId, referrerId, nowIso, endsAt, adminUserId, nowIso]
      });
    }
    const startsAt = start.toISOString();
    const award = await tx.execute({
      sql: `UPDATE owner_referrals SET award_subscription_id = ?, awarded_at = ?, reward_starts_at = ?,
             reward_ends_at = ?, previous_access_ends_at = ?, deferred_reason = NULL
            WHERE id = ? AND awarded_at IS NULL`,
      args: [subscriptionId, nowIso, startsAt, endsAt, previousAccessEndsAt, id]
    });
    if (award.rowsAffected !== 1) throw new ConflictException('The referral has already been awarded.');
    const details = { referralId: id, subscriptionId, previousAccessEndsAt, rewardStartsAt: startsAt, rewardEndsAt: endsAt };
    await tx.execute({
      sql: `INSERT INTO subscription_events (id, organization_id, subscription_id, provider, event_type, provider_event_id, details)
            VALUES (?, ?, ?, 'BRANDSPIRE', 'OWNER_REFERRAL_REWARD', ?, ?)`,
      args: [randomUUID(), referrerId, subscriptionId, id, JSON.stringify(details)]
    });
    await this.audit(tx, referrerId, adminUserId, 'OWNER_REFERRAL_REWARD_AWARDED', id, details);
  }

  private audit(tx: Transaction, organizationId: string, adminUserId: string, action: string, id: string, summary: Record<string, unknown>) {
    return tx.execute({
      sql: `INSERT INTO audit_logs (id, organization_id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
            VALUES (?, ?, ?, 'ADMIN', ?, 'OWNER_REFERRAL', ?, ?)`,
      args: [randomUUID(), organizationId, adminUserId, action, id, JSON.stringify(summary)]
    });
  }
}
