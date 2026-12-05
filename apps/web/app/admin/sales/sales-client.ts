import { adminRequest } from '@/lib/admin-api';
import { withRequestDeadline } from '@/lib/request-deadline';
import type { SalesResponse } from './sales-model';

export async function salesAdmin<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await adminRequest<SalesResponse<T>>(`/sales${path}`, init);
  if (response?.success !== true || !Object.hasOwn(response, 'data')) {
    throw new Error('The sales portal could not complete the request. Please try again.');
  }
  return response.data;
}

export function readSalesAdmin<T>(path: string): Promise<T> {
  return withRequestDeadline(signal => salesAdmin<T>(path, { signal }));
}

export function salesError(reason: unknown, fallback: string) {
  if (reason instanceof Error) {
    if (reason.message === 'ADMIN_SESSION_EXPIRED') return 'Your admin session has ended. Sign in again from the Admin overview.';
    if (reason.name === 'TimeoutError') return 'The request took too long. Check your connection and try again.';
    return reason.message;
  }
  return fallback;
}
