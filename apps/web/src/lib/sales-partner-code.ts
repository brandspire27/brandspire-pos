const salesPartnerCode = /^SP-[0-9A-F]{16}$/;

export function optionalSalesPartnerCode(value: unknown, label: 'installer' | 'referral'): string | undefined {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!code) return undefined;
  if (!salesPartnerCode.test(code)) {
    throw new Error(`Enter the complete ${label} code beginning with SP-, or leave this field blank.`);
  }
  return code;
}
