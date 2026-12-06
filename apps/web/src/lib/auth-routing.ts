import { ApiRequestError, authenticatedApiRequest, isTransientStartupRequest } from '@/lib/firebase';
import { retryStartupRead } from '@/lib/api-startup';
import { withRequestDeadline } from '@/lib/request-deadline';
import { workspaceRoute } from '@/lib/workspace-route';

export function getPostLoginRoute(callerSignal?: AbortSignal) {
  return withRequestDeadline(signal => retryStartupRead(
    async () => {
      const response = await authenticatedApiRequest<unknown>('/auth/route', { signal });
      const route = workspaceRoute(response);
      if (!route) throw new ApiRequestError(503);
      return route;
    },
    isTransientStartupRequest,
    signal
  ), 80_000, callerSignal);
}
