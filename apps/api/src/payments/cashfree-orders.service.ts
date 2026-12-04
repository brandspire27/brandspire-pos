import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { TursoService } from '../database/turso.service';
import { CashfreeService } from './cashfree.service';
import { getRuntimeConfig } from '../config/runtime-config';
import {
  amountInPaise, capturedCashfreePayment, checkCashfreeOrder, paymentEnvironmentAllowed,
  requirePaymentEnvironment, requireUnusedCashfreePayment, type CashfreeOrder
} from './cashfree-integrity';

type Cycle = 'MONTHLY' | 'HALF_YEARLY' | 'YEARLY';
type Session = { id:string; organization_id:string; created_by:string; plan_id:string; billing_cycle:Cycle; term_months:number|null; amount:number; currency:string; status:string; subscription_id:string|null; metadata:string };

@Injectable()
export class CashfreeOrdersService {
  constructor(private readonly database:TursoService, private readonly cashfree:CashfreeService) {}

  async checkout(organizationId:string, ownerId:string, email:string, planId:string, cycle:Cycle) {
    const config = getRuntimeConfig();
    if (!this.cashfree.isConfigured()) throw new BadRequestException('Payments are not configured yet.');
    const mode = requirePaymentEnvironment(this.cashfree.getEnvironment());
    const plan = (await this.database.execute('SELECT * FROM plans WHERE id = ? AND active = 1', [planId])).rows[0];
    const org = (await this.database.execute('SELECT name, phone FROM organizations WHERE id = ?', [organizationId])).rows[0];
    if (!plan || !org) throw new BadRequestException('Plan or business not found');
    const termMonths = cycle === 'YEARLY' ? 12 : cycle === 'HALF_YEARLY' ? 6 : 1;
    const amount = Number(cycle === 'MONTHLY' ? plan.monthly_price : cycle === 'HALF_YEARLY' ? plan.half_yearly_price : plan.yearly_price);
    if (amountInPaise(amount) === undefined || plan.currency !== 'INR') throw new BadRequestException('This plan price is unavailable.');
    if (Number(plan.minimum_months) > termMonths) throw new BadRequestException('This plan requires a longer term. Choose yearly billing.');
    const phone = String(org.phone ?? '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) throw new BadRequestException('Add a valid business mobile number first.');
    if (!config.publicApiUrl) throw new BadRequestException('Public backend URL is missing.');
    // Reserve under a write transaction: concurrent tabs share one unpaid order.
    const reserved = await this.database.transaction(async tx => {
      const existing = (await tx.execute({sql:`SELECT * FROM subscription_checkout_sessions
        WHERE provider='CASHFREE_PG' AND status='CREATED' AND organization_id=? AND created_by=?
        AND plan_id=? AND term_months=? AND amount=? AND currency=? AND json_extract(metadata,'$.mode')=?
        ORDER BY created_at DESC LIMIT 1`,args:[organizationId,ownerId,planId,termMonths,amount,String(plan.currency),mode]})).rows[0];
      if (existing?.request_payload) return {id:String(existing.id),provider_order_id:String(existing.provider_order_id),request_payload:String(existing.request_payload),provider_session_id:existing.provider_session_id ? String(existing.provider_session_id) : null,reused:true};
      const id = randomUUID();
      const orderId = `bsp_${id.replace(/-/g, '')}`;
      const payload = JSON.stringify({order_id:orderId,order_amount:amount,order_currency:plan.currency,
        customer_details:{customer_id:organizationId,customer_name:org.name,customer_email:email,customer_phone:phone},
        order_meta:{return_url:`${config.webOrigins[0]}/owner/subscription?cashfree_order_id=${orderId}`,
          notify_url:`${config.publicApiUrl}/api/payments/cashfree/webhook`},
        order_note:`BrandSpire ${String(plan.name)} ${cycle} - one-time payment`});
      await tx.execute({sql:`INSERT INTO subscription_checkout_sessions
        (id,organization_id,created_by,plan_id,billing_cycle,amount,currency,provider,provider_order_id,metadata,term_months,request_payload)
        VALUES (?,?,?,?,?,?,?,'CASHFREE_PG',?,?,?,?)`,
        args:[id,organizationId,ownerId,planId,cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY',amount,String(plan.currency),orderId,JSON.stringify({mode}),termMonths,payload]});
      return {id,provider_order_id:orderId,request_payload:payload,provider_session_id:null,reused:false};
    });
    const id=String(reserved.id), orderId=String(reserved.provider_order_id);
    if (reserved.reused && reserved.provider_session_id) {
      const result=await this.reconcile(orderId);
      if (result.verified) throw new BadRequestException('This payment is already confirmed. Refresh your subscription; do not pay again.');
      if (['EXPIRED','TERMINATED'].includes(result.providerStatus)) throw new BadRequestException('Previous checkout has closed. Please try again to start a fresh checkout.');
      if (result.providerStatus!=='ACTIVE') throw new BadRequestException('Previous checkout is closing. Check its status before retrying.');
      return {sessionId:id,orderId,paymentSessionId:String(reserved.provider_session_id),amount,currency:plan.currency,billingCycle:cycle};
    }
    // Replay the exact payload/key after a lost provider response.
    const order = await this.cashfree.request<CashfreeOrder>('/orders', {method:'POST',headers:{'x-idempotency-key':id},body:String(reserved.request_payload)});
    checkCashfreeOrder(order, orderId, amount, String(plan.currency));
    if (order.order_status === 'PAID') {
      const result = await this.reconcile(orderId);
      if (result.verified) throw new BadRequestException('This payment is already confirmed. Refresh your subscription; do not pay again.');
    }
    if (['EXPIRED', 'TERMINATED'].includes(order.order_status)) {
      await this.database.execute("UPDATE subscription_checkout_sessions SET status='CLOSED' WHERE id=? AND status='CREATED'", [id]);
    }
    if (order.order_status !== 'ACTIVE' || typeof order.payment_session_id !== 'string' || !order.payment_session_id.trim()) {
      throw new BadGatewayException('Cashfree checkout could not be prepared.');
    }
    const prepared = await this.database.execute("UPDATE subscription_checkout_sessions SET provider_session_id = ? WHERE id = ? AND status = 'CREATED'", [order.payment_session_id,id]);
    if (!prepared.rowsAffected) throw new BadRequestException('Checkout status changed. Check your subscription before starting payment again.');
    return {sessionId:id,orderId,paymentSessionId:order.payment_session_id,amount,currency:plan.currency,billingCycle:cycle};
  }

  async verify(organizationId:string, ownerId:string, orderId:string) {
    const session = (await this.database.execute(`SELECT * FROM subscription_checkout_sessions
      WHERE provider = 'CASHFREE_PG' AND provider_order_id = ? AND organization_id = ? AND created_by = ?`,
      [orderId,organizationId,ownerId])).rows[0];
    if (!session) throw new BadRequestException('Payment checkout not found');
    return this.reconcile(orderId);
  }

  async recoverPending() {
    if (!this.cashfree.isConfigured() || !paymentEnvironmentAllowed(this.cashfree.getEnvironment())) return {checked:0,recovered:0,failed:0};
    const cutoff=new Date(Date.now()-5*60*1000).toISOString();
    const rows=(await this.database.execute(`SELECT id,provider_order_id FROM subscription_checkout_sessions
      WHERE provider='CASHFREE_PG' AND status='CREATED' AND provider_order_id IS NOT NULL
      AND json_extract(metadata,'$.mode')=? AND (last_reconciled_at IS NULL OR last_reconciled_at<?)
      ORDER BY COALESCE(last_reconciled_at,created_at),created_at LIMIT 10`,[this.cashfree.getEnvironment(),cutoff])).rows;
    const summary={checked:0,recovered:0,failed:0};
    for (const row of rows) {
      // Durable lease prevents multiple API instances polling the same order together.
      const claim=await this.database.execute(`UPDATE subscription_checkout_sessions SET last_reconciled_at=?
        WHERE id=? AND status='CREATED' AND (last_reconciled_at IS NULL OR last_reconciled_at<?)`,
        [new Date().toISOString(),row.id,cutoff]);
      if (!claim.rowsAffected) continue;
      summary.checked++;
      try { if ((await this.reconcile(String(row.provider_order_id))).verified) summary.recovered++; }
      catch { summary.failed++; } // Keep the order pending; next lease retries, with no new charge.
    }
    return summary;
  }

  async reconcile(orderId:string) {
    const mode = requirePaymentEnvironment(this.cashfree.getEnvironment());
    const row = (await this.database.execute(`SELECT * FROM subscription_checkout_sessions WHERE provider = 'CASHFREE_PG' AND provider_order_id = ?`, [orderId])).rows[0];
    if (!row) throw new BadRequestException('Unknown payment order');
    const session = row as unknown as Session;
    if (JSON.parse(session.metadata).mode !== mode) throw new BadRequestException('Payment environment does not match this checkout.');
    if (session.status === 'ACTIVATED') return {verified:true,providerStatus:'PAID'};
    const order = await this.cashfree.request<CashfreeOrder>(`/orders/${encodeURIComponent(orderId)}`);
    checkCashfreeOrder(order, orderId, session.amount, session.currency);
    if (order.order_status !== 'PAID') {
      if (['EXPIRED','TERMINATED'].includes(order.order_status)) await this.database.execute(
        "UPDATE subscription_checkout_sessions SET status='CLOSED' WHERE id=? AND status='CREATED'",[session.id]);
      return {verified:false,providerStatus:order.order_status};
    }
    const payments = await this.cashfree.request<unknown>(`/orders/${encodeURIComponent(orderId)}/payments`);
    const payment = capturedCashfreePayment(payments, orderId, session.amount, session.currency);
    await this.database.transaction(async tx => {
      // Serializes webhook/return/retry races; one order can extend access only once.
      const fresh = (await tx.execute({sql:'SELECT status FROM subscription_checkout_sessions WHERE id = ?',args:[session.id]})).rows[0];
      if (fresh?.status === 'ACTIVATED') return;
      if (!fresh || !['CREATED', 'CLOSED'].includes(String(fresh.status))) throw new BadRequestException('Payment checkout is no longer available.');
      await requireUnusedCashfreePayment(tx, payment.id);
      const current = (await tx.execute({sql:'SELECT * FROM subscriptions WHERE organization_id = ? ORDER BY created_at DESC LIMIT 1',args:[session.organization_id]})).rows[0];
      const now = new Date();
      const remaining = current && ['ACTIVE','TRIAL','GRACE_PERIOD'].includes(String(current.status)) && Date.parse(String(current.ends_at)) > now.getTime();
      const start = remaining ? new Date(String(current.ends_at)) : now;
      const endsAt = addBillingPeriod(start,session.term_months === 6 ? 'HALF_YEARLY' : session.term_months === 12 ? 'YEARLY' : session.billing_cycle);
      const subscriptionId = randomUUID();
      await tx.execute({sql:`INSERT INTO subscriptions(id,organization_id,plan_id,status,starts_at,ends_at,provider,provider_status,billing_cycle,last_payment_at,admin_message,created_at,term_months)
        VALUES (?,?,?,'ACTIVE',?,?,'CASHFREE_PG','PAID',?,?,?,?,?)`,
        args:[subscriptionId,session.organization_id,session.plan_id,now.toISOString(),endsAt,session.billing_cycle,payment.paidAt,'One-time payment. Renew manually; no automatic debit.',
          new Date(Math.max(now.getTime(),Date.parse(String(current?.created_at)) + 1 || 0)).toISOString(),session.term_months ?? (session.billing_cycle === 'YEARLY' ? 12 : 1)]});
      await tx.execute({sql:`INSERT INTO payment_transactions(id,organization_id,subscription_id,checkout_session_id,provider,provider_payment_id,amount,currency,status,method,captured_at,metadata)
        VALUES (?,?,?,?,'CASHFREE_PG',?,?,?,'SUCCESS',?,?,?)`,args:[randomUUID(),session.organization_id,subscriptionId,session.id,payment.id,session.amount,session.currency,payment.group,payment.paidAt,JSON.stringify({order_id:orderId,mode})]});
      await tx.execute({sql:`UPDATE subscription_checkout_sessions SET status='ACTIVATED',subscription_id=?,payment_id=?,signature_verified_at=?,updated_at=? WHERE id=?`,args:[subscriptionId,payment.id,now.toISOString(),now.toISOString(),session.id]});
      await tx.execute({sql:`INSERT INTO subscription_events(id,organization_id,subscription_id,provider,event_type,provider_event_id,details) VALUES (?,?,?,'CASHFREE_PG','PAYMENT_VERIFIED',?,?)`,args:[randomUUID(),session.organization_id,subscriptionId,orderId,JSON.stringify({ends_at:endsAt,amount:session.amount})]});
    });
    return {verified:true,providerStatus:'PAID'};
  }

  async webhook(rawBody:Buffer) {
    let payload:any;
    try { payload = JSON.parse(rawBody.toString('utf8')); } catch { throw new BadRequestException('Invalid webhook JSON'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new BadRequestException('Invalid webhook payload');
    const orderId = payload.data?.order?.order_id;
    // Recurring mandate events must never grant access while AutoPay is disabled.
    if (typeof orderId !== 'string') return {ignored:true};
    const eventId = createHash('sha256').update(rawBody).digest('hex');
    const known = (await this.database.execute(`SELECT id FROM subscription_checkout_sessions WHERE provider='CASHFREE_PG' AND provider_order_id=?`,[orderId])).rows[0];
    if (!known) return {ignored:true};
    await this.database.execute(`INSERT INTO payment_webhook_events(id,provider,provider_event_id,event_type,payload_hash) VALUES (?,'CASHFREE',?,?,?) ON CONFLICT(provider,provider_event_id) DO NOTHING`,[randomUUID(),eventId,String(payload.type ?? 'PAYMENT'),eventId]);
    try {
      const result = await this.reconcile(orderId);
      // A success notification can precede the order API becoming consistent.
      // Do not acknowledge it as complete until reconciliation can grant access.
      if (payload.type === 'PAYMENT_SUCCESS_WEBHOOK' && !result.verified) {
        throw new BadGatewayException('Payment confirmation is pending. Retry this notification.');
      }
      await this.database.execute(`UPDATE payment_webhook_events SET processing_status='PROCESSED',error_message=NULL,processed_at=? WHERE provider='CASHFREE' AND provider_event_id=?`,[new Date().toISOString(),eventId]);
      return result;
    } catch (error) {
      await this.database.execute(`UPDATE payment_webhook_events SET processing_status='FAILED',error_message='Payment reconciliation failed; retry required' WHERE provider='CASHFREE' AND provider_event_id=?`,[eventId]);
      throw error;
    }
  }
}

export function addBillingPeriod(start:Date, cycle:Cycle) {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + (cycle === 'YEARLY' ? 12 : cycle === 'HALF_YEARLY' ? 6 : 1));
  const last = new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()+1,0)).getUTCDate();
  end.setUTCDate(Math.min(day,last));
  return end.toISOString();
}
