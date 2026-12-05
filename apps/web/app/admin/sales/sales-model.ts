export type PartnerStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';

export type Partner = {
  id: string;
  name: string;
  email: string;
  phone: string;
  status: PartnerStatus;
  note: string | null;
  createdAt: string;
  installations: number;
  earnedPaise: number;
  paidPaise: number;
  balancePaise: number;
  trainingComplete: boolean;
  partnerCode: string | null;
  referralEarnedPaise: number;
  referralPaidPaise: number;
};

export type Business = {
  id: string;
  businessName: string;
  ownerName: string | null;
  ownerEmail: string | null;
  ownerPhone: string | null;
  state: string | null;
  alreadyAttributed: boolean;
  eligible: boolean;
  eligibility: 'ALREADY_ATTRIBUTED' | 'OWNER_REVIEW' | 'PAID' | 'LEGACY_REVIEW' | 'PAYMENT_PENDING';
  partnerName: string | null;
  installerPartnerId: string | null;
  installerPartnerName: string | null;
  installerCode: string | null;
};

export type Installation = {
  id: string;
  partnerId: string;
  partnerName: string;
  organizationId: string;
  businessName: string;
  ownerName: string | null;
  ownerEmail: string | null;
  ownerPhone: string | null;
  commissionPaise: number;
  reference: string;
  installedAt: string;
  paidAt: string | null;
};

type PayoutDestination =
  | { method: 'BANK'; accountName: string; accountNumber: string; ifsc: string }
  | { method: 'UPI'; upiId: string }
  | { method: 'QR'; imageBase64: string; mimeType: 'image/png' | 'image/jpeg' };

export type Payout = {
  configured: boolean;
  method: 'BANK' | 'UPI' | 'QR' | null;
  masked: string | null;
  updatedAt: string | null;
  version: string | null;
  details: PayoutDestination | null;
  history: { id: string; amountPaise: number; reference: string; paidAt: string }[];
  referralRewards: { id: string; amountPaise: number; referredPartnerName: string; createdAt: string; paidAt: string | null }[];
};

export type TrainingVideo = {
  id: string;
  title: string;
  description: string;
  required: boolean;
  published: boolean;
  durationSeconds: number;
  completedCount: number;
};

export type SalesResponse<T> = { success: true; data: T };

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export function salesMoney(paise: number) {
  return currency.format(paise / 100);
}

export function parseCommission(amount: string) {
  const trimmed = amount.trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [rupees, paise = ''] = trimmed.split('.');
  const total = Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
  return total > 0 && total <= 100_000_000 ? total : null;
}

/** Export only explicit business fields and neutralize spreadsheet formulas in text. */
function csvCell(value: string | number | null): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let cell = (value ?? '').replaceAll('\0', '');
  if (/^\s*[=+\-@]|^[\t\r\n]/u.test(cell)) cell = `'${cell}`;
  return `"${cell.replaceAll('"', '""')}"`;
}

function csv(rows: (string | number | null)[][]) {
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}

export function partnersCsv(partners: Partner[]) {
  return csv([
    ['Partner', 'Email', 'Phone', 'Status', 'Required training', 'Verified installations', 'Earned (INR)', 'Paid (INR)', 'Balance (INR)', 'Applied on', 'Partner code', 'Referral rewards earned (INR)', 'Referral rewards paid (INR)'],
    ...partners.map(partner => [partner.name, partner.email, partner.phone, partner.status, partner.trainingComplete ? 'Up to date' : 'Pending', partner.installations,
      partner.earnedPaise / 100, partner.paidPaise / 100, partner.balancePaise / 100, partner.createdAt,
      partner.partnerCode, (partner.referralEarnedPaise ?? 0) / 100, (partner.referralPaidPaise ?? 0) / 100])
  ]);
}

export function installationsCsv(installations: Installation[]) {
  return csv([
    ['Business', 'Owner', 'Owner email', 'Owner phone', 'Sales partner', 'Installation date', 'Commission (INR)', 'Payout status', 'Paid on'],
    ...installations.map(row => [row.businessName, row.ownerName, row.ownerEmail, row.ownerPhone, row.partnerName,
      row.installedAt, row.commissionPaise / 100, row.paidAt ? 'Paid' : 'Unpaid', row.paidAt])
  ]);
}

export function downloadSalesFile(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
