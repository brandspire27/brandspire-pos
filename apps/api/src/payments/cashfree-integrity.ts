import { BadGatewayException, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { Transaction } from '@libsql/client';
import { getRuntimeConfig, type RuntimeConfig } from '../config/runtime-config';

type Mode = RuntimeConfig['cashfreeEnv'];
export type CashfreeOrder = {
  order_id: string;
  order_amount: number;
  order_currency: string;
  order_status: string;
  payment_session_id?: string;
};
type CashfreePayment = {
  cf_payment_id?: string | number;
  order_id?: string;
  is_captured?: boolean;
  payment_status?: string;
  payment_amount?: number;
  payment_currency?: string;
  payment_time?: string;
  payment_completion_time?: string;
  payment_group?: string;
};

export function paymentEnvironmentAllowed(mode: Mode): boolean {
  return mode === (getRuntimeConfig().appEnv === 'production' ? 'production' : 'sandbox');
}

export function requirePaymentEnvironment(mode: Mode): Mode {
  if (!paymentEnvironmentAllowed(mode)) {
    throw new ServiceUnavailableException('Payments are unavailable in this environment. Please try again later.');
  }
  return mode;
}

export function amountInPaise(amount: unknown): number | undefined {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  const scaled = amount * 100;
  const paise = Math.round(scaled);
  return Number.isSafeInteger(paise) && paise > 0 && Math.abs(paise - scaled) < 0.000001 ? paise : undefined;
}

export function checkCashfreeOrder(order: CashfreeOrder, orderId: string, amount: number, currency: string) {
  const expected = amountInPaise(amount);
  if (!order || order.order_id !== orderId || expected === undefined ||
      amountInPaise(order.order_amount) !== expected || order.order_currency !== currency) {
    throw new BadGatewayException('Payment order identity, amount or currency mismatch.');
  }
  if (!['ACTIVE', 'PAID', 'EXPIRED', 'TERMINATED', 'TERMINATION_REQUESTED'].includes(order.order_status)) {
    throw new BadGatewayException('Payment order status could not be confirmed.');
  }
}

export function capturedCashfreePayment(payments: unknown, orderId: string, amount: number, currency: string) {
  const expected = amountInPaise(amount);
  const matches = new Map<string, CashfreePayment>();
  if (Array.isArray(payments) && expected !== undefined) {
    for (const payment of payments as CashfreePayment[]) {
      if (!payment || payment.order_id !== orderId || payment.payment_status !== 'SUCCESS' ||
          payment.is_captured !== true || amountInPaise(payment.payment_amount) !== expected || payment.payment_currency !== currency) continue;
      const rawId = payment.cf_payment_id;
      const id = typeof rawId === 'string' ? rawId : typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : '';
      if (/^[A-Za-z0-9_-]{1,128}$/.test(id)) matches.set(id, payment);
    }
  }
  if (matches.size !== 1) throw new BadGatewayException('Successful payment is not confirmed yet. Please check again.');
  const [id, payment] = matches.entries().next().value!;
  const timestamp = payment.payment_completion_time ?? payment.payment_time;
  const paidAt = typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp))
    ? new Date(timestamp).toISOString()
    : new Date().toISOString();
  return { id, paidAt, group: typeof payment.payment_group === 'string' ? payment.payment_group : null };
}

/** Both checkout flows call this under their write transaction before granting anything. */
export async function requireUnusedCashfreePayment(tx: Transaction, paymentId: string) {
  const existing = await tx.execute({
    sql: `SELECT 1 FROM payment_transactions WHERE provider = 'CASHFREE_PG' AND provider_payment_id = ?
          UNION ALL
          SELECT 1 FROM installation_checkout_sessions WHERE provider = 'CASHFREE_PG' AND provider_payment_id = ?
          LIMIT 1`,
    args: [paymentId, paymentId]
  });
  if (existing.rows.length) throw new BadRequestException('This payment is already linked to another checkout. Contact support.');
}
