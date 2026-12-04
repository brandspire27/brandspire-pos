import { ApiRequestError, authenticatedApiRequest } from '@/lib/firebase';
import { withRequestDeadline } from '@/lib/request-deadline';
import { workspaceRoute } from '@/lib/workspace-route';

export async function getPostLoginRoute() {
  return withRequestDeadline(async signal => {
    async function lookup() {
      const response = await authenticatedApiRequest<unknown>('/auth/route', { signal });
      const route = workspaceRoute(response);
      if (!route) throw new ApiRequestError(503);
      return route;
    }
    try { return await lookup(); }
    catch (error) {
      if (!(error instanceof ApiRequestError) || ![502, 503, 504].includes(error.status)) throw error;
      // The hosting edge may return an HTML startup page before requests reach the API.
      await new Promise<void>(resolve => setTimeout(resolve, 1_500));
      signal.throwIfAborted();
      return lookup();
    }
  });
}
