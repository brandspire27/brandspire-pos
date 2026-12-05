const allowedRoutes = new Set(['/', '/owner', '/staff', '/admin', '/sales', '/auth/status', '/auth/login']);

export function workspaceRoute(response: unknown): string | null {
  if (!response || typeof response !== 'object' || !('success' in response) || response.success !== true || !('data' in response)) return null;
  const data = response.data;
  if (!data || typeof data !== 'object' || !('route' in data) || typeof data.route !== 'string') return null;
  return allowedRoutes.has(data.route) ? data.route : null;
}
