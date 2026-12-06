import { authenticatedApiRequest } from '@/lib/firebase';
import { withRequestDeadline } from '@/lib/request-deadline';

export type Partner = {
  id: string;
  name: string;
  email: string;
  phone: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  note: string | null;
  createdAt: string;
  partnerCode: string | null;
};

export type ReferralReward = {
  id: string;
  amountPaise: number;
  referredPartnerName: string;
  createdAt: string;
  paidAt: string | null;
};

export type SalesDashboard = {
  partner: Partner;
  summary: {
    installations: number; earnedPaise: number; paidPaise: number; balancePaise: number;
    referralEarnedPaise: number; referralPaidPaise: number;
  };
  installations: Array<{ id: string; businessName: string; commissionPaise: number; reference: string; installedAt: string; paidAt: string | null }>;
  referralRewards: ReferralReward[];
};

export type PayoutHolderDetails = { accountName: string; mobileNumber: string };

export type PayoutDestination = PayoutHolderDetails & (
  | { method: 'BANK'; accountNumber: string; ifsc: string }
  | { method: 'UPI'; upiId: string }
  | { method: 'QR'; imageBase64: string; mimeType: 'image/png' | 'image/jpeg' }
);

export type PartnerPayoutData = {
  configured: boolean;
  method: PayoutDestination['method'] | null;
  masked: string | null;
  updatedAt: string | null;
  version: string | null;
  holderDetailsRequired: boolean;
  holderMobileMasked: string | null;
  history: Array<{ id: string; amountPaise: number; reference: string; paidAt: string }>;
};

export type TrainingItem = {
  id: string;
  title: string;
  description: string;
  required: boolean;
  durationSeconds: number;
  completedAt: string | null;
};

export async function salesRequest<T>(route: string, options?: Omit<RequestInit, 'signal'>): Promise<T> {
  const result = await withRequestDeadline(signal => authenticatedApiRequest<{ success: true; data: T }>(`/sales${route}`, { ...options, signal }));
  if (result?.success !== true || !Object.hasOwn(result, 'data')) throw new Error('Could not load Sales Partner data. Try again.');
  return result.data;
}

const formatRupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const formatDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });

export function rupees(paise: number) {
  return Number.isFinite(paise) ? formatRupees.format(paise / 100) : '—';
}

export function salesDate(value: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? formatDate.format(date) : '—';
}

export function salesError(reason: unknown, fallback: string) {
  if (reason instanceof DOMException && reason.name === 'TimeoutError') return 'The server took too long to respond. Try again.';
  return reason instanceof Error ? reason.message : fallback;
}
