import { ApiRequestError, authenticatedApiRequest, getFirebaseAuth, isTransientStartupRequest } from '@/lib/firebase';
import { retryStartupRead } from '@/lib/api-startup';
import { withRequestDeadline } from '@/lib/request-deadline';
import type { User } from 'firebase/auth';

export type MemberRole = 'OWNER' | 'STAFF';

export type CurrentOrganization = {
  organizationId: string;
  organizationName: string;
  role: MemberRole;
  preferredLanguage: 'en' | 'hi' | 'hinglish';
  subscriptionStatus: string;
  endsAt: string | null;
  adminMessage: string | null;
};

const WORKSPACE_CACHE_KEY = 'brandspire_pos_workspace_v1';
const WORKSPACE_CACHE_TTL = 5 * 60 * 1000;

type WorkspaceCache = { savedAt:number; value:CurrentOrganization };

export function getCachedOrganization(): CurrentOrganization | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceCache;
    if (!parsed?.value || !parsed.savedAt) return null;
    if (Date.now() - parsed.savedAt > WORKSPACE_CACHE_TTL) return null;
    return parsed.value;
  } catch {
    return null;
  }
}

export function clearWorkspaceCache() {
  if (typeof window === 'undefined') return;
  try { window.localStorage.removeItem(WORKSPACE_CACHE_KEY); } catch { /* Browser storage may be disabled. */ }
}

function cacheWorkspace(value: CurrentOrganization) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify({ savedAt:Date.now(), value } satisfies WorkspaceCache));
  } catch {
    // Cache is a performance enhancement only.
  }
}

function normalizeWorkspace(row: Record<string,unknown>): CurrentOrganization {
  return {
    organizationId: String(row.organization_id ?? ''),
    organizationName: String(row.organization_name ?? 'Your Business'),
    role: String(row.role ?? 'STAFF') as MemberRole,
    preferredLanguage: String(row.preferred_language ?? 'en') as CurrentOrganization['preferredLanguage'],
    subscriptionStatus: String(row.subscription_status ?? 'PENDING_APPROVAL'),
    endsAt: row.ends_at ? String(row.ends_at) : null,
    adminMessage: row.admin_message ? String(row.admin_message) : null
  };
}

let workspaceRequest: { user: User; signal: AbortSignal; result: Promise<CurrentOrganization | null> } | undefined;

export async function getCurrentOrganization(): Promise<CurrentOrganization | null> {
  return withRequestDeadline(async signal => {
    const auth = getFirebaseAuth();
    await auth.authStateReady();
    signal.throwIfAborted();
    const user = auth.currentUser;
    if (!user) { clearWorkspaceCache(); return null; }
    if (workspaceRequest?.user === user && !workspaceRequest.signal.aborted) return workspaceRequest.result;

    const result = retryStartupRead(async () => {
      if (auth.currentUser !== user) return null;
      try {
        const response = await authenticatedApiRequest<{ success: true; data: CurrentOrganization | null }>('/pos/workspace', { signal });
        if (auth.currentUser !== user) throw new ApiRequestError(401);
        if (response?.success !== true || !Object.hasOwn(response, 'data')) throw new ApiRequestError(503);
        const current = response.data;
        if (current === null) { clearWorkspaceCache(); return null; }
        if (!current?.organizationId || !['OWNER', 'STAFF'].includes(current.role)) throw new ApiRequestError(503);
        cacheWorkspace(current);
        return current;
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 401) {
          if (auth.currentUser === user) clearWorkspaceCache();
          return null;
        }
        throw error;
      }
    }, isTransientStartupRequest, signal);
    const entry = { user, signal, result };
    workspaceRequest = entry;
    try { return await result; }
    finally { if (workspaceRequest === entry) workspaceRequest = undefined; }
  }, 80_000);
}

export function isSubscriptionUsable(status: string, endsAt: string | null) {
  if (!['TRIAL', 'ACTIVE', 'GRACE_PERIOD'].includes(status)) return false;
  return typeof endsAt === 'string' && Date.parse(endsAt) > Date.now();
}

export function isTrialExpired(status: string, endsAt: string | null) {
  return status === 'TRIAL' && !!endsAt && new Date(endsAt).getTime() <= Date.now();
}

export function formatINR(value: number | string | null | undefined) {
  const number = Number(value ?? 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2
  }).format(Number.isFinite(number) ? number : 0);
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}
