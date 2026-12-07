import {
  BadRequestException, ConflictException, ForbiddenException, Injectable,
  NotFoundException, UnauthorizedException
} from '@nestjs/common';
import type { Row } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { FirebaseAdminService } from '../common/firebase-admin.service';
import type { FirebaseRequest } from '../common/firebase-auth.guard';
import { getRuntimeConfig } from '../config/runtime-config';
import { TursoService } from '../database/turso.service';
import { createPartnerCode, dedicatedSalesAccount, findApprovedPartnerCode, optionalPartnerCode } from './sales-partner-code';

const referralRewardPaise = 10_000;

const applicationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number.'),
  referralCode: optionalPartnerCode('Enter the referral code in the format shown.')
}).strict();

const reviewSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
  note: z.string().trim().max(500).optional()
}).strict();

const installationSchema = z.object({
  partnerId: z.string().uuid(),
  organizationId: z.string().min(1).max(120),
  commissionPaise: z.number().int().positive().max(100_000_000),
  reference: z.string().trim().min(3).max(240),
  installerOverrideReason: z.string().trim().min(10).max(240).optional()
}).strict();

type PartnerStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
export type Partner = {
  id: string;
  name: string;
  email: string;
  phone: string;
  status: PartnerStatus;
  note: string | null;
  createdAt: string;
  partnerCode: string | null;
};

const reviewTransitions: Record<PartnerStatus, PartnerStatus[]> = {
  PENDING: ['APPROVED', 'REJECTED'],
  APPROVED: ['SUSPENDED'],
  REJECTED: ['APPROVED'],
  SUSPENDED: ['APPROVED']
};

const trainingComplete = `NOT EXISTS (
  SELECT 1 FROM sales_training t
  WHERE t.required = 1 AND t.published = 1 AND NOT EXISTS (
    SELECT 1 FROM sales_training_completion c WHERE c.training_id = t.id AND c.partner_id = p.id
  )
)`;

const installationSummary = `COUNT(i.id) AS installations,
  COALESCE(SUM(i.commission_paise), 0) AS earned_paise,
  COALESCE(SUM(CASE WHEN i.paid_at IS NOT NULL THEN i.commission_paise ELSE 0 END), 0) AS paid_paise`;

const referralSummary = `(SELECT COALESCE(SUM(r.amount_paise), 0)
    FROM sales_referral_rewards r WHERE r.referrer_partner_id = p.id) AS referral_earned_paise,
  (SELECT COALESCE(SUM(r.amount_paise), 0)
    FROM sales_referral_rewards r WHERE r.referrer_partner_id = p.id AND r.paid_at IS NOT NULL) AS referral_paid_paise`;

const installationRows = `SELECT i.*, p.name AS partner_name, o.name AS business_name,
    COALESCE(a.owner_name, u.display_name) AS owner_name,
    COALESCE(a.email, u.email) AS owner_email, COALESCE(a.phone, o.phone) AS owner_phone
  FROM sales_installations i JOIN sales_partners p ON p.id = i.partner_id
  JOIN organizations o ON o.id = i.organization_id
  JOIN user_profiles u ON u.firebase_uid = o.owner_user_id
  LEFT JOIN owner_applications a ON a.auth_user_id = o.owner_user_id`;

// Checkout evidence is checked both when listing businesses and in the attribution transaction.
const organizationRows = `WITH businesses AS (
  SELECT o.id, o.name AS business_name, o.status AS organization_status, o.state,
    COALESCE(a.owner_name, u.display_name) AS owner_name,
    COALESCE(a.email, u.email) AS owner_email, COALESCE(a.phone, o.phone) AS owner_phone,
    i.id AS installation_id, i.partner_id, p.name AS partner_name,
    a.installation_partner_id AS installer_partner_id,
    installer.name AS installer_partner_name, installer.partner_code AS installer_code,
    (o.status = 'ACTIVE' AND u.disabled = 0 AND a.status = 'APPROVED' AND EXISTS (
      SELECT 1 FROM organization_members m WHERE m.organization_id = o.id
        AND m.user_id = o.owner_user_id AND m.role = 'OWNER' AND m.active = 1
    )) AS active_owner,
    (SELECT s.id FROM installation_checkout_sessions s
      WHERE s.application_id = a.id AND s.amount = a.installation_amount AND s.currency = 'INR'
        AND NOT EXISTS (SELECT 1 FROM sales_installations prior WHERE prior.checkout_id = s.id AND prior.organization_id <> o.id)
        AND (
        (a.installation_payment_method = 'CASHFREE' AND s.provider = 'CASHFREE_PG' AND s.status = 'PAID'
          AND length(s.provider_order_id) > 0 AND length(s.provider_payment_id) > 0
          AND length(s.paid_at) > 0 AND json_extract(s.metadata, '$.mode') = ?)
        OR (a.installation_payment_method = 'CASH_ON_INSTALLATION' AND s.provider = 'CASH_ON_INSTALLATION'
          AND s.status = 'COLLECTED' AND length(s.collected_at) > 0 AND s.collected_by IS NOT NULL)
      ) ORDER BY s.created_at DESC LIMIT 1) AS checkout_id,
    (a.id IS NOT NULL AND a.installation_payment_method IS NULL AND a.installation_amount IS NULL
      AND a.installation_package_code IS NULL AND NOT EXISTS (
        SELECT 1 FROM installation_checkout_sessions s WHERE s.application_id = a.id
      )) AS legacy
  FROM organizations o JOIN user_profiles u ON u.firebase_uid = o.owner_user_id
  LEFT JOIN owner_applications a ON a.auth_user_id = o.owner_user_id
  LEFT JOIN sales_installations i ON i.organization_id = o.id
  LEFT JOIN sales_partners p ON p.id = i.partner_id
  LEFT JOIN sales_partners installer ON installer.id = a.installation_partner_id
)`;

function partnerFromRow(row: Row): Partner {
  return {
    id: String(row.id), name: String(row.name), email: String(row.email), phone: String(row.phone),
    status: row.status as PartnerStatus, note: row.note == null ? null : String(row.note), createdAt: String(row.created_at),
    partnerCode: row.partner_code == null ? null : String(row.partner_code)
  };
}

function summaryFromRow(row: Row) {
  const referralEarnedPaise = Number(row.referral_earned_paise);
  const referralPaidPaise = Number(row.referral_paid_paise);
  const earnedPaise = Number(row.earned_paise) + referralEarnedPaise;
  const paidPaise = Number(row.paid_paise) + referralPaidPaise;
  return { installations: Number(row.installations), earnedPaise, paidPaise, balancePaise: earnedPaise - paidPaise,
    referralEarnedPaise, referralPaidPaise };
}

function installationFromRow(row: Row) {
  return {
    id: String(row.id), partnerId: String(row.partner_id), partnerName: String(row.partner_name),
    organizationId: String(row.organization_id), businessName: String(row.business_name),
    commissionPaise: Number(row.commission_paise), reference: String(row.reference),
    createdAt: String(row.created_at), installedAt: String(row.created_at),
    paidAt: row.paid_at == null ? null : String(row.paid_at),
    payoutId: row.payout_id == null ? null : String(row.payout_id)
  };
}

function adminInstallationFromRow(row: Row) {
  return {
    ...installationFromRow(row),
    ownerName: row.owner_name == null ? null : String(row.owner_name),
    ownerEmail: String(row.owner_email),
    ownerPhone: row.owner_phone == null ? null : String(row.owner_phone),
    installerOverrideReason: row.installer_override_reason == null ? null : String(row.installer_override_reason)
  };
}

function eligibility(row: Row) {
  if (row.installation_id) return 'ALREADY_ATTRIBUTED';
  if (!row.active_owner) return 'OWNER_REVIEW';
  if (row.checkout_id) return 'PAID';
  if (row.legacy) return 'LEGACY_REVIEW';
  return 'PAYMENT_PENDING';
}

function searchPattern(search: unknown) {
  return typeof search === 'string' ? `%${search.trim().slice(0, 120).replace(/[\\%_]/g, '\\$&')}%` : '%';
}

@Injectable()
export class SalesService {
  constructor(private readonly database: TursoService, private readonly firebase: FirebaseAdminService) {}

  async apply(request: FirebaseRequest, input: unknown): Promise<Partner> {
    const parsed = applicationSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Check your application details.');
    const { firebaseUid: userId, firebaseEmail: email } = request;
    if (!userId || !email) throw new UnauthorizedException('Sign in to submit your application.');
    return this.database.transaction(async (tx) => {
      const account = await tx.execute({
        sql: `SELECT 1 FROM user_profiles p WHERE p.firebase_uid = ? AND p.email = ? COLLATE NOCASE AND p.disabled = 0
          AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.user_id = p.firebase_uid)
          AND NOT EXISTS (SELECT 1 FROM platform_admins x WHERE x.user_id = p.firebase_uid)
          AND NOT EXISTS (SELECT 1 FROM owner_applications a WHERE a.auth_user_id = p.firebase_uid)`,
        args: [userId, email]
      });
      if (!account.rows.length) throw new ConflictException('Use a separate account to apply as a sales partner.');
      const { name, phone, referralCode } = parsed.data;
      const found = await tx.execute({
        sql: `SELECT p.*, referrer.partner_code AS saved_referral_code FROM sales_partners p
              LEFT JOIN sales_partners referrer ON referrer.id = p.referred_by_partner_id WHERE p.user_id = ?`,
        args: [userId]
      });
      const existing = found.rows[0];
      if (existing) {
        if (referralCode && referralCode !== existing.saved_referral_code) {
          throw new ConflictException('The referral code cannot be changed after the application is submitted.');
        }
        return partnerFromRow(existing);
      }
      let referrerId: string | null = null;
      if (referralCode) {
        const referrer = await findApprovedPartnerCode(tx, referralCode);
        if (!referrer || referrer.user_id === userId || referrer.phone === phone) {
          throw new BadRequestException('That referral code is unavailable. Check it with the Sales Partner who invited you or leave it blank.');
        }
        referrerId = String(referrer.id);
      }
      await tx.execute({
        sql: `INSERT INTO sales_partners(id, user_id, name, email, phone, partner_code, referred_by_partner_id)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [randomUUID(), userId, name, email, phone, createPartnerCode(), referrerId]
      });
      const result = await tx.execute({ sql: 'SELECT * FROM sales_partners WHERE user_id = ?', args: [userId] });
      return partnerFromRow(result.rows[0]);
    });
  }

  async me(request: FirebaseRequest): Promise<Partner | null> {
    const { firebaseUid: userId, firebaseEmail: email } = request;
    if (!userId || !email) throw new UnauthorizedException('Sign in to view your application.');
    const result = await this.database.execute(
      `SELECT p.* FROM sales_partners p JOIN user_profiles u ON u.firebase_uid = p.user_id
       WHERE p.user_id = ? AND p.email = ? COLLATE NOCASE AND u.email = p.email AND u.disabled = 0
         AND ${dedicatedSalesAccount}`, [userId, email]
    );
    return result.rows[0] ? partnerFromRow(result.rows[0]) : null;
  }

  async assertApproved(request: FirebaseRequest): Promise<Partner> {
    if (!request.firebaseEmailVerified) throw new ForbiddenException('Verify your email to open the sales portal.');
    const partner = await this.me(request);
    if (partner?.status !== 'APPROVED') throw new ForbiddenException('Sales partner approval is required.');
    return partner;
  }

  async dashboard(request: FirebaseRequest) {
    const partner = await this.assertApproved(request);
    const [totals, history, referralRewards] = await Promise.all([
      this.database.execute(`SELECT ${installationSummary}, ${referralSummary}
        FROM sales_partners p LEFT JOIN sales_installations i ON i.partner_id = p.id WHERE p.id = ?`, [partner.id]),
      this.database.execute(`${installationRows} WHERE i.partner_id = ? ORDER BY i.created_at DESC, i.id LIMIT 100`, [partner.id]),
      this.listReferralRewards(partner.id)
    ]);
    return { partner, summary: summaryFromRow(totals.rows[0]), installations: history.rows.map(installationFromRow), referralRewards };
  }

  async listReferralRewards(partnerId: string) {
    const result = await this.database.execute(
      `SELECT r.id, r.amount_paise AS amountPaise, p.name AS referredPartnerName, r.created_at AS createdAt, r.paid_at AS paidAt
       FROM sales_referral_rewards r JOIN sales_partners p ON p.id = r.referred_partner_id
       WHERE r.referrer_partner_id = ? ORDER BY (r.paid_at IS NOT NULL), r.created_at DESC, r.id`, [partnerId]
    );
    return result.rows;
  }

  async listPartners(search?: string) {
    const pattern = searchPattern(search);
    const result = await this.database.execute(
      `SELECT p.*, ${installationSummary}, ${referralSummary}, ${trainingComplete} AS training_complete,
              inviter.name AS inviter_name, inviter.partner_code AS inviter_code
       FROM sales_partners p LEFT JOIN sales_installations i ON i.partner_id = p.id
       LEFT JOIN sales_partners inviter ON inviter.id = p.referred_by_partner_id
       WHERE p.name LIKE ? ESCAPE '\\' OR p.email LIKE ? ESCAPE '\\' OR p.phone LIKE ? ESCAPE '\\'
       GROUP BY p.id ORDER BY (p.status = 'PENDING') DESC, p.created_at DESC, p.id`,
      [pattern, pattern, pattern]
    );
    return result.rows.map((row) => ({
      ...partnerFromRow(row), ...summaryFromRow(row), trainingComplete: Boolean(row.training_complete),
      referredByPartnerId: row.referred_by_partner_id == null ? null : String(row.referred_by_partner_id),
      referredByPartnerName: row.inviter_name == null ? null : String(row.inviter_name),
      referredByPartnerCode: row.inviter_code == null ? null : String(row.inviter_code)
    }));
  }

  async reviewPartner(adminUserId: string, partnerId: string, input: unknown) {
    const parsed = reviewSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Check the review details.');
    const { status, note } = parsed.data;
    const found = await this.database.execute('SELECT * FROM sales_partners WHERE id = ?', [partnerId]);
    const current = found.rows[0];
    if (!current) throw new NotFoundException('Sales partner not found.');
    if (current.status === status && (current.note ?? null) === (note || null)) return partnerFromRow(current);
    if (!reviewTransitions[current.status as PartnerStatus].includes(status)) {
      throw new ConflictException('This review action is unavailable for the current status.');
    }
    if (status === 'APPROVED') {
      const account = await this.firebase.auth().getUser(String(current.user_id));
      if (account.disabled || !account.emailVerified || account.email?.toLowerCase() !== String(current.email).toLowerCase()) {
        throw new BadRequestException('The applicant must verify their original email before approval.');
      }
    }
    return this.database.transaction(async (tx) => {
      const updated = await tx.execute({
        sql: `UPDATE sales_partners AS p SET status = ?, note = ?, reviewed_by = ?,
                reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE p.id = ? AND p.status = ? AND (? <> 'APPROVED' OR (
                ${dedicatedSalesAccount} AND EXISTS (SELECT 1 FROM user_profiles u
                 WHERE u.firebase_uid = p.user_id AND u.email = p.email AND u.disabled = 0)
              )) RETURNING *`,
        args: [status, note || null, adminUserId, partnerId, current.status, status]
      });
      if (!updated.rows.length) throw new ConflictException('Account access changed. Refresh before reviewing the application.');
      await tx.execute({
        sql: `INSERT INTO audit_logs(id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
              VALUES (?, ?, 'ADMIN', 'SALES_PARTNER_REVIEWED', 'SALES_PARTNER', ?, ?)`,
        args: [randomUUID(), adminUserId, partnerId, JSON.stringify({ previousStatus: current.status, status })]
      });
      return partnerFromRow(updated.rows[0]);
    });
  }

  async listOrganizations(search?: string) {
    const pattern = searchPattern(search);
    const result = await this.database.execute(
      `${organizationRows} SELECT * FROM businesses
       WHERE business_name LIKE ? ESCAPE '\\' OR owner_name LIKE ? ESCAPE '\\' OR owner_email LIKE ? ESCAPE '\\'
          OR owner_phone LIKE ? ESCAPE '\\'
       ORDER BY (active_owner = 1 AND installation_id IS NULL AND (checkout_id IS NOT NULL OR legacy = 1)) DESC,
          business_name COLLATE NOCASE, id LIMIT 100`,
      [getRuntimeConfig().cashfreeEnv, pattern, pattern, pattern, pattern]
    );
    return result.rows.map((row) => {
      const reason = eligibility(row);
      return {
        id: String(row.id), businessName: String(row.business_name),
        ownerName: row.owner_name == null ? null : String(row.owner_name), ownerEmail: String(row.owner_email),
        ownerPhone: row.owner_phone == null ? null : String(row.owner_phone), state: row.state == null ? null : String(row.state),
        alreadyAttributed: reason === 'ALREADY_ATTRIBUTED', eligible: reason === 'PAID' || reason === 'LEGACY_REVIEW',
        eligibility: reason, status: String(row.organization_status),
        partnerId: row.partner_id == null ? null : String(row.partner_id),
        partnerName: row.partner_name == null ? null : String(row.partner_name),
        installerPartnerId: row.installer_partner_id == null ? null : String(row.installer_partner_id),
        installerPartnerName: row.installer_partner_name == null ? null : String(row.installer_partner_name),
        installerCode: row.installer_code == null ? null : String(row.installer_code)
      };
    });
  }

  async listInstallations(search?: string) {
    const pattern = searchPattern(search);
    const result = await this.database.execute(
      `${installationRows}
       WHERE o.name LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\' OR i.reference LIKE ? ESCAPE '\\'
         OR COALESCE(a.owner_name, u.display_name) LIKE ? ESCAPE '\\' OR COALESCE(a.email, u.email) LIKE ? ESCAPE '\\'
         OR COALESCE(a.phone, o.phone) LIKE ? ESCAPE '\\'
       ORDER BY i.created_at DESC, i.id`, [pattern, pattern, pattern, pattern, pattern, pattern]
    );
    return result.rows.map(adminInstallationFromRow);
  }

  async addInstallation(adminUserId: string, input: unknown) {
    const parsed = installationSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Check the installation details.');
    const { partnerId, organizationId, commissionPaise, reference, installerOverrideReason } = parsed.data;
    return this.database.transaction(async (tx) => {
      const existing = await tx.execute({ sql: `${installationRows} WHERE i.organization_id = ?`, args: [organizationId] });
      const prior = existing.rows[0];
      if (prior) {
        if (prior.partner_id === partnerId && Number(prior.commission_paise) === commissionPaise && prior.reference === reference &&
            (prior.installer_override_reason ?? null) === (installerOverrideReason ?? null)) {
          return adminInstallationFromRow(prior);
        }
        throw new ConflictException('This business already has a verified installation.');
      }
      const candidate = await tx.execute({
        sql: `SELECT p.id, p.referred_by_partner_id, ${trainingComplete} AS training_complete
          FROM sales_partners p JOIN user_profiles u ON u.firebase_uid = p.user_id
          WHERE p.id = ? AND p.status = 'APPROVED' AND u.email = p.email AND u.disabled = 0 AND ${dedicatedSalesAccount}`,
        args: [partnerId]
      });
      const partner = candidate.rows[0];
      if (!partner) throw new BadRequestException('Choose an active, approved sales partner.');
      if (!partner.training_complete) throw new BadRequestException('The partner must finish required training before an installation is credited.');
      const organizations = await tx.execute({
        sql: `${organizationRows} SELECT * FROM businesses WHERE id = ?`,
        args: [getRuntimeConfig().cashfreeEnv, organizationId]
      });
      const organization = organizations.rows[0];
      if (!organization) throw new NotFoundException('Business not found.');
      const claimedInstaller = organization.installer_partner_id;
      const isInstallerOverride = Boolean(claimedInstaller && claimedInstaller !== partnerId);
      if (isInstallerOverride && !installerOverrideReason) {
        throw new ConflictException('The owner signed up with a different installer code. Enter a reason to credit another partner.');
      }
      if (!isInstallerOverride && installerOverrideReason) {
        throw new BadRequestException('An installer correction reason is only needed when the signup code points to another partner.');
      }
      const evidence = eligibility(organization);
      if (evidence !== 'PAID' && evidence !== 'LEGACY_REVIEW') {
        throw new BadRequestException('The business must have an active, approved owner and a verified installation payment.');
      }
      const id = randomUUID();
      await tx.execute({
        sql: `INSERT INTO sales_installations(id, partner_id, organization_id, commission_paise, reference,
                                            checkout_id, created_by, installer_override_reason)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [id, partnerId, organizationId, commissionPaise, reference, organization.checkout_id, adminUserId, installerOverrideReason ?? null]
      });
      if (partner.referred_by_partner_id && evidence === 'PAID') {
        const rewardId = randomUUID();
        const reward = await tx.execute({
          sql: `INSERT INTO sales_referral_rewards(id, referrer_partner_id, referred_partner_id, installation_id, amount_paise)
                SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (
                  SELECT 1 FROM sales_installations i WHERE i.partner_id = ? AND i.checkout_id IS NOT NULL AND i.id <> ?
                ) ON CONFLICT(referred_partner_id) DO NOTHING`,
          args: [rewardId, partner.referred_by_partner_id, partnerId, id, referralRewardPaise, partnerId, id]
        });
        if (reward.rowsAffected === 1) await tx.execute({
          sql: `INSERT INTO audit_logs(id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
                VALUES (?, ?, 'ADMIN', 'SALES_REFERRAL_REWARDED', 'sales_referral_reward', ?, ?)`,
          args: [randomUUID(), adminUserId, rewardId, JSON.stringify({
            referredPartnerId: partnerId, referrerPartnerId: partner.referred_by_partner_id, installationId: id, amountPaise: referralRewardPaise
          })]
        });
      }
      await tx.execute({
        sql: `INSERT INTO audit_logs(id, organization_id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
              VALUES (?, ?, ?, 'ADMIN', 'SALES_INSTALLATION_VERIFIED', 'SALES_INSTALLATION', ?, ?)`,
        args: [randomUUID(), organizationId, adminUserId, id, JSON.stringify({
          partnerId, commissionPaise, evidence,
          ...(isInstallerOverride ? { claimedInstallerPartnerId: claimedInstaller, installerOverrideReason } : {})
        })]
      });
      const created = await tx.execute({ sql: `${installationRows} WHERE i.id = ?`, args: [id] });
      return adminInstallationFromRow(created.rows[0]);
    });
  }
}
