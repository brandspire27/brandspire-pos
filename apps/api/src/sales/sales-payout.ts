import { BadRequestException, Body, ConflictException, Controller, Get, Header, Injectable, NotFoundException, Param, Patch, Post, Put, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import type { Row } from '@libsql/client';
import { z } from 'zod';
import { AdminAuthGuard } from '../admin/admin-auth.guard';
import { FirebaseAuthGuard, type FirebaseRequest } from '../common/firebase-auth.guard';
import { TursoService } from '../database/turso.service';
import { SalesService } from './sales.service';

const qrLimit = 350 * 1024;
const savedAccountName = z.string().trim().min(2).max(100);
const holderFields = {
  accountName: savedAccountName.regex(/\p{L}/u),
  mobileNumber: z.string().trim().max(24).regex(/^\+?[0-9 ()-]+$/)
    .transform(value => value.replace(/[ ()-]/g, '').replace(/^\+?91(?=\d{10}$)/, ''))
    .pipe(z.string().regex(/^[6-9]\d{9}$/))
};
const bankFields = {
  method: z.literal('BANK'),
  accountNumber: z.string().trim().regex(/^\d{8,24}$/),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/)
};
const upiFields = {
  method: z.literal('UPI'),
  upiId: z.string().trim().max(100).regex(/^[A-Za-z0-9._-]{2,}@[A-Za-z0-9.-]{2,}$/)
};
const qrFields = {
  method: z.literal('QR'),
  mimeType: z.enum(['image/png', 'image/jpeg']),
  imageBase64: z.string().min(12).max(Math.ceil(qrLimit / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/)
};
const payoutDetails = z.discriminatedUnion('method', [
  z.object({ ...bankFields, ...holderFields }).strict(),
  z.object({ ...upiFields, ...holderFields }).strict(),
  z.object({ ...qrFields, ...holderFields }).strict()
]);
// Old encrypted destinations may contain only the method fields and a bank account name.
const legacyHolderFields = { accountName: savedAccountName.optional(), mobileNumber: holderFields.mobileNumber.optional() };
const storedPayoutDetails = z.discriminatedUnion('method', [
  z.object({ ...bankFields, ...legacyHolderFields, accountName: savedAccountName }).strict(),
  z.object({ ...upiFields, ...legacyHolderFields }).strict(),
  z.object({ ...qrFields, ...legacyHolderFields }).strict()
]);
const completeHolder = z.object(holderFields);
const updatePayoutHolder = z.object({ ...holderFields, destinationVersion: z.string().uuid() }).strict();
type Details = z.infer<typeof payoutDetails>;
type StoredDetails = z.infer<typeof storedPayoutDetails>;
type Destination = { method: Details['method']; masked: string; encrypted_details: string; version: string; updated_at: string };
type AdminRequest = { adminUserId: string };
const destinationQuery = 'SELECT method, masked, encrypted_details, version, updated_at FROM sales_payout_destinations WHERE partner_id = ?';

function readDestination(row: Row | undefined): Destination | undefined {
  if (!row) return undefined;
  const method = row.method;
  if (method !== 'BANK' && method !== 'UPI' && method !== 'QR') {
    throw new ServiceUnavailableException('The saved payout details are unavailable. Contact Brandspire support.');
  }
  return {
    method,
    masked: String(row.masked),
    encrypted_details: String(row.encrypted_details),
    version: String(row.version),
    updated_at: String(row.updated_at)
  };
}

const recordPayout = z.object({
  partnerId: z.string().uuid(),
  installationIds: z.array(z.string().uuid()).max(100).default([]),
  rewardIds: z.array(z.string().uuid()).max(100).default([]),
  destinationVersion: z.string().uuid(),
  reference: z.string().trim().min(5).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9 /._-]*$/)
}).strict();

function encryptionKey(): Buffer | undefined {
  const value = process.env.SALES_PAYOUT_ENCRYPTION_KEY?.trim();
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return undefined;
  const key = Buffer.from(value, 'base64');
  return key.length === 32 ? key : undefined;
}

export function isSalesPayoutConfigured() {
  return Boolean(encryptionKey());
}

function requiredKey() {
  const key = encryptionKey();
  if (!key) throw new ServiceUnavailableException('Secure payout details are not configured yet. Contact Brandspire support.');
  return key;
}

function associatedData(partnerId: string, version: string, method: string) {
  return Buffer.from(`brandspire:sales:payout:v1:${partnerId}:${version}:${method}`, 'utf8');
}

function encrypt(details: Details, partnerId: string, version: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', requiredKey(), nonce);
  cipher.setAAD(associatedData(partnerId, version, details.method));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(details), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function decrypt(destination: Destination, partnerId: string): StoredDetails {
  const key = requiredKey();
  try {
    const record = Buffer.from(destination.encrypted_details, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, record.subarray(0, 12));
    decipher.setAuthTag(record.subarray(12, 28));
    decipher.setAAD(associatedData(partnerId, destination.version, destination.method));
    const value = storedPayoutDetails.parse(JSON.parse(Buffer.concat([decipher.update(record.subarray(28)), decipher.final()]).toString('utf8')));
    if (value.method !== destination.method) throw new Error('Saved payout method mismatch');
    return value;
  } catch {
    throw new ServiceUnavailableException('The saved payout details are unavailable. Contact Brandspire support.');
  }
}

function holderIsComplete(details: StoredDetails | null): details is Details {
  return details !== null && completeHolder.safeParse(details).success;
}

function destinationSummary(destination: Destination | undefined, details: StoredDetails | null) {
  const complete = holderIsComplete(details);
  return {
    method: destination?.method ?? null,
    masked: destination?.masked ?? null,
    version: destination?.version ?? null,
    updatedAt: destination?.updated_at ?? null,
    holderDetailsRequired: details !== null && !complete,
    holderMobileMasked: complete ? `••••••${details.mobileNumber.slice(-4)}` : null
  };
}

function maskedDetails(details: Details) {
  if (details.method === 'BANK') return `Account ending ${details.accountNumber.slice(-4)}`;
  if (details.method === 'UPI') {
    const [name, provider] = details.upiId.split('@');
    return `${name.slice(0, 1)}***@${provider}`;
  }
  const image = Buffer.from(details.imageBase64, 'base64');
  const valid = details.mimeType === 'image/png'
    ? image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : image.length >= 4 && image[0] === 255 && image[1] === 216 && image[2] === 255;
  if (!valid || image.length > qrLimit) throw new BadRequestException('Upload a valid PNG or JPG image of your payment QR, up to 350 KB.');
  return 'Payment QR';
}

@Injectable()
export class SalesPayoutService {
  constructor(private readonly database: TursoService, private readonly sales: SalesService) {}

  private async destination(partnerId: string): Promise<Destination | undefined> {
    const result = await this.database.execute(destinationQuery, [partnerId]);
    return readDestination(result.rows[0]);
  }

  private async history(partnerId: string) {
    const result = await this.database.execute(`SELECT id, amount_paise AS amountPaise, reference, paid_at AS paidAt FROM sales_payouts WHERE partner_id = ? ORDER BY paid_at DESC LIMIT 100`, [partnerId]);
    return result.rows;
  }

  async own(request: FirebaseRequest) {
    const partner = await this.sales.assertApproved(request);
    const [destination, history] = await Promise.all([this.destination(partner.id), this.history(partner.id)]);
    const configured = isSalesPayoutConfigured();
    const details = configured && destination ? decrypt(destination, partner.id) : null;
    return { configured, ...destinationSummary(destination, details), history };
  }

  async save(request: FirebaseRequest, input: unknown) {
    const partner = await this.sales.assertApproved(request);
    const parsed = payoutDetails.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Enter the account holder’s full name, a valid Indian mobile number and the payout details.');
    const details = parsed.data;
    const masked = maskedDetails(details);
    const version = randomUUID();
    const ciphertext = encrypt(details, partner.id, version);
    const result = await this.database.execute(
      `INSERT INTO sales_payout_destinations(partner_id, method, masked, encrypted_details, version)
       SELECT id, ?, ?, ?, ? FROM sales_partners WHERE id = ? AND status = 'APPROVED'
       ON CONFLICT(partner_id) DO UPDATE SET method = excluded.method, masked = excluded.masked,
         encrypted_details = excluded.encrypted_details, version = excluded.version, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      [details.method, masked, ciphertext, version, partner.id]);
    if (!result.rowsAffected) throw new ConflictException('Your partner access changed. Contact Brandspire support.');
    return this.own(request);
  }

  async updateHolder(request: FirebaseRequest, input: unknown) {
    const partner = await this.sales.assertApproved(request);
    const parsed = updatePayoutHolder.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Enter the account holder’s full name and a valid Indian mobile number.');
    const { destinationVersion, ...holder } = parsed.data;

    await this.database.transaction(async tx => {
      const result = await tx.execute({ sql: destinationQuery, args: [partner.id] });
      const destination = readDestination(result.rows[0]);
      if (destination?.version !== destinationVersion) throw new ConflictException('Payout details changed. Refresh before updating the account holder.');
      const details: Details = { ...decrypt(destination, partner.id), ...holder };
      const version = randomUUID();
      const ciphertext = encrypt(details, partner.id, version);
      const saved = await tx.execute({
        sql: `UPDATE sales_payout_destinations
              SET encrypted_details = ?, version = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE partner_id = ? AND version = ?
                AND EXISTS (SELECT 1 FROM sales_partners WHERE id = ? AND status = 'APPROVED')`,
        args: [ciphertext, version, partner.id, destination.version, partner.id]
      });
      if (!saved.rowsAffected) throw new ConflictException('Your payout details or partner access changed. Refresh and try again.');
    });
    return this.own(request);
  }

  async reveal(partnerId: string, adminId: string) {
    if (!z.string().uuid().safeParse(partnerId).success) throw new BadRequestException('Invalid sales partner.');
    const partner = await this.database.execute('SELECT id FROM sales_partners WHERE id = ?', [partnerId]);
    if (!partner.rows.length) throw new NotFoundException('Sales partner unavailable.');
    const [destination, history, referralRewards] = await Promise.all([
      this.destination(partnerId), this.history(partnerId), this.sales.listReferralRewards(partnerId)
    ]);
    const configured = isSalesPayoutConfigured();
    const details = configured && destination ? decrypt(destination, partnerId) : null;
    const complete = holderIsComplete(details);
    if (complete) await this.database.execute(
      `INSERT INTO audit_logs(id, actor_user_id, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, 'ADMIN', 'SALES_PAYOUT_DESTINATION_VIEWED', 'sales_partner', ?)`,
      [randomUUID(), adminId, partnerId]);
    return { configured, ...destinationSummary(destination, details), details: complete ? details : null, history, referralRewards };
  }

  async record(adminId: string, input: unknown) {
    const parsed = recordPayout.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Select payable items and enter the transfer reference.');
    const { partnerId, installationIds, rewardIds, destinationVersion, reference } = parsed.data;
    const totalItems = installationIds.length + rewardIds.length;
    if (totalItems < 1 || totalItems > 100) throw new BadRequestException('Select between 1 and 100 payable items.');
    const groups = [
      { table: 'sales_installations', partnerColumn: 'partner_id', amountColumn: 'commission_paise', ids: installationIds },
      { table: 'sales_referral_rewards', partnerColumn: 'referrer_partner_id', amountColumn: 'amount_paise', ids: rewardIds }
    ];
    if (groups.some(group => new Set(group.ids).size !== group.ids.length)) {
      throw new BadRequestException('Select each payable item once.');
    }

    return this.database.transaction(async tx => {
      const existing = await tx.execute({ sql: 'SELECT * FROM sales_payouts WHERE reference = ?', args: [reference] });
      const prior = existing.rows[0];
      if (prior) {
        const changedReference = () => new ConflictException('This transfer reference already belongs to a different payout.');
        if (prior.partner_id !== partnerId || prior.destination_version !== destinationVersion) throw changedReference();
        for (const { table, ids } of groups) {
          const linked = await tx.execute({ sql: `SELECT id FROM ${table} WHERE payout_id = ?`, args: [prior.id] });
          if (linked.rows.length !== ids.length || linked.rows.some(row => !ids.includes(String(row.id)))) throw changedReference();
        }
        return { id: prior.id, amountPaise: prior.amount_paise, reference: prior.reference, paidAt: prior.paid_at };
      }
      requiredKey();
      const savedDestination = await tx.execute({ sql: destinationQuery, args: [partnerId] });
      const destination = readDestination(savedDestination.rows[0]);
      if (destination?.version !== destinationVersion) throw new ConflictException('Payout details changed. Confirm the correct destination before recording this payment.');
      if (!holderIsComplete(decrypt(destination, partnerId))) {
        throw new ConflictException('The partner must add the account holder’s full name and mobile number before a new payout.');
      }
      const selectedGroups = groups.filter(group => group.ids.length).map(group => ({
        ...group,
        unpaidSelection: `WHERE ${group.partnerColumn} = ? AND paid_at IS NULL AND payout_id IS NULL AND id IN (${group.ids.map(() => '?').join(',')})`
      }));
      let amountPaise = 0;
      for (const { table, amountColumn, ids, unpaidSelection } of selectedGroups) {
        const selected = await tx.execute({
          sql: `SELECT ${amountColumn} AS amount FROM ${table} ${unpaidSelection}`, args: [partnerId, ...ids]
        });
        if (selected.rows.length !== ids.length) throw new ConflictException('One or more items are already paid or belong to a different partner.');
        amountPaise += selected.rows.reduce((total, row) => total + Number(row.amount), 0);
      }
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw new BadRequestException('There is no payable amount on the selected items.');

      const id = randomUUID();
      const paidAt = new Date().toISOString();
      await tx.execute({ sql: 'INSERT INTO sales_payouts(id, partner_id, amount_paise, reference, destination_version, recorded_by, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [id, partnerId, amountPaise, reference, destinationVersion, adminId, paidAt] });
      for (const { table, ids, unpaidSelection } of selectedGroups) {
        const updated = await tx.execute({
          sql: `UPDATE ${table} SET paid_at = ?, payout_id = ? ${unpaidSelection}`, args: [paidAt, id, partnerId, ...ids]
        });
        if (updated.rowsAffected !== ids.length) throw new ConflictException('Payout items changed. Refresh before recording.');
      }
      await tx.execute({
        sql: `INSERT INTO audit_logs(id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
              VALUES (?, ?, 'ADMIN', 'SALES_PAYOUT_RECORDED', 'sales_payout', ?, ?)`,
        args: [randomUUID(), adminId, id, JSON.stringify({ partnerId, amountPaise,
          installationCount: installationIds.length, rewardCount: rewardIds.length })]
      });
      return { id, amountPaise, reference, paidAt };
    });
  }
}

@Controller('sales/payout')
@UseGuards(FirebaseAuthGuard)
export class SalesPayoutController {
  constructor(private readonly payouts: SalesPayoutService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  async own(@Req() request: FirebaseRequest) { return { success: true, data: await this.payouts.own(request) }; }
  @Put()
  @Header('Cache-Control', 'private, no-store')
  async save(@Req() request: FirebaseRequest, @Body() input: unknown) { return { success: true, data: await this.payouts.save(request, input) }; }
  @Patch('holder')
  @Header('Cache-Control', 'private, no-store')
  async updateHolder(@Req() request: FirebaseRequest, @Body() input: unknown) {
    return { success: true, data: await this.payouts.updateHolder(request, input) };
  }
}

@Controller('admin/sales')
@UseGuards(AdminAuthGuard)
export class SalesPayoutAdminController {
  constructor(private readonly payouts: SalesPayoutService) {}
  @Get('partners/:id/payout')
  @Header('Cache-Control', 'private, no-store')
  async reveal(@Param('id') id: string, @Req() request: AdminRequest) {
    return { success: true, data: await this.payouts.reveal(id, request.adminUserId) };
  }
  @Post('payouts') async record(@Req() request: AdminRequest, @Body() input: unknown) {
    return { success: true, data: await this.payouts.record(request.adminUserId, input) };
  }
}
