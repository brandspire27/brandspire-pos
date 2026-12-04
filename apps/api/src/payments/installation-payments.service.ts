import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getRuntimeConfig } from '../config/runtime-config';
import { TursoService } from '../database/turso.service';
import { CashfreeService } from './cashfree.service';
import {
  amountInPaise, capturedCashfreePayment, checkCashfreeOrder, paymentEnvironmentAllowed,
  requirePaymentEnvironment, requireUnusedCashfreePayment, type CashfreeOrder
} from './cashfree-integrity';

const verifySchema = z.strictObject({ orderId: z.string().regex(/^bspi_[a-f0-9]{32}$/) });

type Application = {
  id: string;
  email: string;
  business_name: string;
  phone: string;
  status: string;
  installation_package_code: string | null;
  installation_amount: number | null;
  installation_payment_method: string | null;
};
type CheckoutSession = {
  id: string;
  application_id: string;
  provider: string;
  provider_order_id: string | null;
  provider_session_id: string | null;
  provider_payment_id?: string | null;
  amount: number;
  currency: string;
  status: string;
  request_payload: string | null;
  metadata: string;
};

@Injectable()
export class InstallationPaymentsService {
  constructor(private readonly database: TursoService, private readonly cashfree: CashfreeService) {}

  async checkout(ownerUserId: string) {
    if (!this.cashfree.isConfigured()) throw new BadRequestException('Payments are not configured yet.');
    const mode = requirePaymentEnvironment(this.cashfree.getEnvironment());
    const applicationResult = await this.database.execute(
      `SELECT id, email, business_name, phone, status, installation_package_code, installation_amount,
         installation_payment_method
       FROM owner_applications WHERE auth_user_id = ? LIMIT 1`,
      [ownerUserId]
    );
    const application = applicationResult.rows[0] as unknown as Application | undefined;
    if (!application) throw new BadRequestException('Submit an owner application before starting installation payment.');
    if (application.status !== 'PENDING') throw new BadRequestException('Installation checkout is only available for pending applications.');
    if (application.installation_payment_method !== 'CASHFREE') {
      throw new BadRequestException('This application did not choose Cashfree for installation payment.');
    }
    if (!application.installation_package_code || amountInPaise(application.installation_amount) === undefined) {
      throw new BadRequestException('Choose an available printer package before paying.');
    }

    const config = getRuntimeConfig();
    if (!config.publicApiUrl) throw new BadRequestException('Public backend URL is missing.');
    const reserve = () => this.reserveSession(application, config.publicApiUrl!, config.webOrigins[0], mode);
    let session = await reserve();
    if (session.status === 'PAID') return this.checkoutResult(session, null);
    if (session.provider_session_id && session.provider_order_id) {
      const current = await this.reconcile(session.provider_order_id);
      if (current.verified) return this.checkoutResult(session, null);
      if (current.providerStatus === 'EXPIRED' || current.providerStatus === 'TERMINATED') {
        session = await reserve();
        if (session.status === 'PAID') return this.checkoutResult(session, null);
      } else if (current.providerStatus === 'ACTIVE') {
        return this.checkoutResult(session, session.provider_session_id);
      } else {
        throw new BadRequestException('Previous checkout is closing. Check its status before retrying.');
      }
    }
    if (!session.provider_order_id || !session.request_payload) {
      throw new BadGatewayException('Cashfree installation checkout could not be prepared.');
    }

    const order = await this.cashfree.request<CashfreeOrder>('/orders', {
      method: 'POST',
      headers: { 'x-idempotency-key': session.id },
      body: session.request_payload
    });
    checkCashfreeOrder(order, session.provider_order_id, session.amount, session.currency);
    if (order.order_status === 'PAID') {
      const result = await this.reconcile(session.provider_order_id);
      if (result.verified) return this.checkoutResult(session, null);
    }
    if (['EXPIRED', 'TERMINATED'].includes(order.order_status)) {
      await this.database.execute("UPDATE installation_checkout_sessions SET status = 'CLOSED' WHERE id = ? AND status = 'CREATED'", [session.id]);
    }
    if (order.order_status !== 'ACTIVE' || typeof order.payment_session_id !== 'string' || !order.payment_session_id.trim()) {
      throw new BadGatewayException('Cashfree installation checkout could not be prepared.');
    }
    const prepared = await this.database.execute(
      `UPDATE installation_checkout_sessions SET provider_session_id = ?, updated_at = ?
       WHERE id = ? AND status = 'CREATED'`,
      [order.payment_session_id, new Date().toISOString(), session.id]
    );
    if (!prepared.rowsAffected) throw new BadRequestException('Checkout status changed. Check the installation payment before retrying.');
    return this.checkoutResult(session, order.payment_session_id);
  }

  async verify(ownerUserId: string, input: unknown) {
    const parsed = verifySchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Invalid installation payment verification payload.');
    const owned = await this.database.execute(
      `SELECT 1 FROM installation_checkout_sessions s
       JOIN owner_applications a ON a.id = s.application_id
       WHERE s.provider = 'CASHFREE_PG' AND s.provider_order_id = ? AND a.auth_user_id = ? LIMIT 1`,
      [parsed.data.orderId, ownerUserId]
    );
    if (!owned.rows.length) throw new BadRequestException('Installation checkout not found.');
    return this.reconcile(parsed.data.orderId);
  }

  async refreshForApplication(applicationId: string) {
    const mode = this.cashfree.getEnvironment();
    if (!paymentEnvironmentAllowed(mode)) return undefined;
    const readSession = async () => {
      const result = await this.database.execute(
        `SELECT s.provider_order_id, s.provider, s.status
         FROM installation_checkout_sessions s JOIN owner_applications a ON a.id = s.application_id
         WHERE a.id = ? AND a.installation_payment_method = 'CASHFREE'
           AND s.provider = 'CASHFREE_PG' AND s.amount = a.installation_amount
           AND s.currency = 'INR' AND json_extract(s.metadata, '$.mode') = ?
           AND (s.status <> 'PAID' OR length(s.provider_payment_id) > 0)
         ORDER BY (s.status = 'PAID') DESC, s.created_at DESC LIMIT 1`,
        [applicationId, mode]
      );
      return result.rows[0] as unknown as { provider_order_id: string | null; provider: string; status: string } | undefined;
    };
    const session = await readSession();
    if (session?.provider === 'CASHFREE_PG' && session.status === 'CREATED' && session.provider_order_id) {
      await this.reconcile(session.provider_order_id);
      return readSession();
    }
    return session;
  }

  async collectCash(applicationId: string, adminUserId: string) {
    return this.database.transaction(async tx => {
      const result = await tx.execute({
        sql: `SELECT s.id, s.status, s.amount, a.installation_package_code
              FROM installation_checkout_sessions s
              JOIN owner_applications a ON a.id = s.application_id
              WHERE s.application_id = ? AND s.provider = 'CASH_ON_INSTALLATION'
                AND a.installation_payment_method = 'CASH_ON_INSTALLATION'
                AND a.status IN ('PENDING', 'APPROVED') AND s.amount = a.installation_amount
              ORDER BY s.created_at DESC LIMIT 1`,
        args: [applicationId]
      });
      const session = result.rows[0] as unknown as { id: string; status: string; amount: number; installation_package_code: string | null } | undefined;
      if (!session) throw new BadRequestException('Cash-on-installation charge not found.');
      if (session.status === 'COLLECTED') return { collected: true, alreadyCollected: true };
      if (session.status !== 'DUE') throw new BadRequestException('This installation charge is not awaiting cash collection.');

      const now = new Date().toISOString();
      const updated = await tx.execute({
        sql: `UPDATE installation_checkout_sessions SET status = 'COLLECTED', collected_at = ?, collected_by = ?, updated_at = ?
              WHERE id = ? AND status = 'DUE'`,
        args: [now, adminUserId, now, session.id]
      });
      if (!updated.rowsAffected) throw new BadRequestException('Cash collection status changed. Refresh and try again.');
      await tx.execute({
        sql: `INSERT INTO audit_logs(id, organization_id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
              VALUES (?, NULL, ?, 'ADMIN', 'INSTALLATION_CASH_COLLECTED', 'OWNER_APPLICATION', ?, ?)`,
        args: [randomUUID(), adminUserId, applicationId, JSON.stringify({
          amount: session.amount,
          package_code: session.installation_package_code
        })]
      });
      return { collected: true, alreadyCollected: false };
    });
  }

  async webhook(rawBody: Buffer) {
    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, any>;
    } catch {
      throw new BadRequestException('Invalid webhook JSON.');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new BadRequestException('Invalid webhook payload.');
    }
    const orderId = payload.data?.order?.order_id;
    if (typeof orderId !== 'string') return { ignored: true };
    const known = await this.database.execute(
      `SELECT id FROM installation_checkout_sessions WHERE provider = 'CASHFREE_PG' AND provider_order_id = ?`,
      [orderId]
    );
    if (!known.rows.length) return { ignored: true };

    const eventId = createHash('sha256').update(rawBody).digest('hex');
    await this.database.execute(
      `INSERT INTO payment_webhook_events(id, provider, provider_event_id, event_type, payload_hash)
       VALUES (?, 'CASHFREE', ?, ?, ?) ON CONFLICT(provider, provider_event_id) DO NOTHING`,
      [randomUUID(), eventId, String(payload.type ?? 'PAYMENT'), eventId]
    );
    try {
      const result = await this.reconcile(orderId);
      if (payload.type === 'PAYMENT_SUCCESS_WEBHOOK' && !result.verified) {
        throw new BadGatewayException('Installation payment confirmation is pending. Retry this notification.');
      }
      await this.database.execute(
        `UPDATE payment_webhook_events SET processing_status = 'PROCESSED', error_message = NULL, processed_at = ?
         WHERE provider = 'CASHFREE' AND provider_event_id = ?`,
        [new Date().toISOString(), eventId]
      );
      return result;
    } catch (error) {
      await this.database.execute(
        `UPDATE payment_webhook_events SET processing_status = 'FAILED', error_message = 'Installation payment reconciliation failed; retry required'
         WHERE provider = 'CASHFREE' AND provider_event_id = ?`,
        [eventId]
      );
      throw error;
    }
  }

  private checkoutResult(session: CheckoutSession, paymentSessionId: string | null) {
    return {
      orderId: session.provider_order_id!,
      paymentSessionId,
      amount: session.amount,
      currency: session.currency,
      mode: this.cashfree.getEnvironment(),
      alreadyPaid: paymentSessionId === null
    };
  }

  private async reserveSession(application: Application, publicApiUrl: string, webOrigin: string, mode: 'sandbox' | 'production'): Promise<CheckoutSession> {
    return this.database.transaction(async tx => {
      const applicationCurrent = await tx.execute({
        sql: `SELECT 1 FROM owner_applications WHERE id = ? AND status = 'PENDING'
              AND installation_payment_method = 'CASHFREE' AND installation_amount = ? AND installation_package_code = ?`,
        args: [application.id, application.installation_amount, application.installation_package_code]
      });
      if (!applicationCurrent.rows.length) throw new BadRequestException('Application changed. Check your application status before paying.');
      const existing = await tx.execute({
        sql: `SELECT * FROM installation_checkout_sessions
              WHERE application_id = ? AND provider = 'CASHFREE_PG' AND amount = ?
                AND json_extract(metadata, '$.mode') = ?
                AND (status = 'CREATED' OR (status = 'PAID' AND length(provider_payment_id) > 0))
              ORDER BY (status = 'PAID') DESC, created_at DESC LIMIT 1`,
        args: [application.id, application.installation_amount, mode]
      });
      if (existing.rows[0]) return existing.rows[0] as unknown as CheckoutSession;

      const id = randomUUID();
      const orderId = `bspi_${id.replace(/-/g, '')}`;
      const requestPayload = JSON.stringify({
        order_id: orderId,
        order_amount: application.installation_amount,
        order_currency: 'INR',
        customer_details: {
          customer_id: application.id,
          customer_name: application.business_name,
          customer_email: application.email,
          customer_phone: application.phone
        },
        order_meta: {
          return_url: `${webOrigin}/auth/status?installation_order_id=${orderId}`,
          notify_url: `${publicApiUrl}/api/payments/cashfree/webhook`
        },
        order_note: `Brandspire POS installation - ${application.installation_package_code}`
      });
      await tx.execute({
        sql: `INSERT INTO installation_checkout_sessions
              (id, application_id, provider, provider_order_id, amount, currency, status, request_payload, metadata)
              VALUES (?, ?, 'CASHFREE_PG', ?, ?, 'INR', 'CREATED', ?, ?)`,
        args: [id, application.id, orderId, application.installation_amount, requestPayload,
          JSON.stringify({ mode })]
      });
      return {
        id,
        application_id: application.id,
        provider: 'CASHFREE_PG',
        provider_order_id: orderId,
        provider_session_id: null,
        amount: application.installation_amount!,
        currency: 'INR',
        status: 'CREATED',
        request_payload: requestPayload,
        metadata: JSON.stringify({ mode })
      };
    });
  }

  private async reconcile(orderId: string) {
    const mode = requirePaymentEnvironment(this.cashfree.getEnvironment());
    const result = await this.database.execute(
      `SELECT s.* FROM installation_checkout_sessions s JOIN owner_applications a ON a.id = s.application_id
       WHERE s.provider = 'CASHFREE_PG' AND s.provider_order_id = ? AND s.amount = a.installation_amount
         AND a.installation_payment_method = 'CASHFREE' LIMIT 1`,
      [orderId]
    );
    const session = result.rows[0] as unknown as CheckoutSession | undefined;
    if (!session) throw new BadRequestException('Unknown installation payment order.');
    if (JSON.parse(session.metadata).mode !== mode) {
      throw new BadRequestException('Payment environment does not match this checkout.');
    }
    if (session.status === 'PAID') {
      if (!session.provider_payment_id) throw new BadGatewayException('Recorded installation payment details could not be confirmed.');
      return { verified: true, providerStatus: 'PAID' };
    }

    const order = await this.cashfree.request<CashfreeOrder>(`/orders/${encodeURIComponent(orderId)}`);
    checkCashfreeOrder(order, orderId, session.amount, session.currency);
    if (order.order_status !== 'PAID') {
      if (['EXPIRED', 'TERMINATED'].includes(order.order_status)) {
        await this.database.execute(
          `UPDATE installation_checkout_sessions SET status = 'CLOSED', updated_at = ?
           WHERE id = ? AND status = 'CREATED'`,
          [new Date().toISOString(), session.id]
        );
      }
      return { verified: false, providerStatus: order.order_status };
    }

    const payments = await this.cashfree.request<unknown>(`/orders/${encodeURIComponent(orderId)}/payments`);
    const payment = capturedCashfreePayment(payments, orderId, session.amount, session.currency);
    await this.database.transaction(async tx => {
      const fresh = await tx.execute({
        sql: `SELECT s.status FROM installation_checkout_sessions s JOIN owner_applications a ON a.id = s.application_id
              WHERE s.id = ? AND s.amount = a.installation_amount AND a.installation_payment_method = 'CASHFREE'`,
        args: [session.id]
      });
      if (fresh.rows[0]?.status === 'PAID') return;
      if (!fresh.rows.length) throw new BadRequestException('Installation checkout is no longer available.');
      await requireUnusedCashfreePayment(tx, payment.id);
      const updated = await tx.execute({
        sql: `UPDATE installation_checkout_sessions
              SET status = 'PAID', provider_payment_id = ?, paid_at = ?, metadata = ?, updated_at = ?
              WHERE id = ? AND status IN ('CREATED', 'CLOSED')`,
        args: [payment.id, payment.paidAt, JSON.stringify({
          mode,
          order_id: orderId,
          payment_group: payment.group
        }), new Date().toISOString(), session.id]
      });
      if (!updated.rowsAffected) throw new BadRequestException('Installation payment could not be recorded.');
    });
    return { verified: true, providerStatus: 'PAID' };
  }
}
