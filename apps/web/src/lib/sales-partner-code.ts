const salesPartnerCode = /^SP-[0-9A-F]{16}$/;

export function optionalSalesPartnerCode(value: unknown, label: 'installer' | 'referral'): string | undefined {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!code) return undefined;
  if (!salesPartnerCode.test(code)) {
    throw new Error(`Enter the complete ${label} code beginning with SP-, or leave this field blank.`);
  }
  return code;
}

export function salesInviteLink(origin: string, code: string): string {
  const url = new URL('/sales', origin);
  url.searchParams.set('ref', code);
  return url.href;
}

export function salesInviteCode(search: string): string {
  return codeFromLink(search, 'ref');
}

export function salesInstallerLink(origin: string, code: string): string {
  const url = new URL('/auth/signup', origin);
  url.searchParams.set('installerCode', code);
  return url.href;
}

export function salesInstallerCode(search: string): string {
  return codeFromLink(search, 'installerCode');
}

function codeFromLink(search: string, field: 'ref' | 'installerCode'): string {
  const code = new URLSearchParams(search).get(field)?.trim().toUpperCase() ?? '';
  return salesPartnerCode.test(code) ? code : '';
}
