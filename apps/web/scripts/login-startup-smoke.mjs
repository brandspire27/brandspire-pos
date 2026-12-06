import assert from 'node:assert/strict';
import { withRequestDeadline } from '../src/lib/request-deadline.ts';
import { workspaceRoute } from '../src/lib/workspace-route.ts';
import { retryStartupRead } from '../src/lib/api-startup.ts';
import { ApiRequestError, isTransientStartupRequest } from '../src/lib/firebase.ts';

for (const route of ['/admin', '/owner', '/staff', '/sales', '/auth/status', '/auth/login']) {
  assert.equal(workspaceRoute({ success: true, data: { route } }), route);
}
for (const response of [null, {}, '<html>Starting server</html>', { success: true, data: null },
  { success: false, data: { route: '/owner' } }, { success: true, data: { route: 'https://example.test/owner' } }]) {
  assert.equal(workspaceRoute(response), null, 'A startup page or invalid response cannot select a workspace');
}
let signal;
await assert.rejects(withRequestDeadline(current => {
  signal = current;
  return new Promise(() => {});
}, 15), { name: 'TimeoutError' });
assert.equal(signal.aborted, true, 'Timeout cancels an active network read');
assert.equal(await withRequestDeadline(async current => {
  assert.equal(current.aborted, false);
  return '/owner';
}, 1000), '/owner', 'A quick connection does not wait for the timeout');
await assert.rejects(withRequestDeadline(async () => { throw new Error('unavailable'); }, 1000), /unavailable/);

let attempts = 0;
const resumed = await withRequestDeadline(signal => retryStartupRead(async () => {
  attempts += 1;
  if (attempts === 1) throw new TypeError('Starting service connection');
  if (attempts === 2) throw new ApiRequestError(503);
  return '/owner';
}, isTransientStartupRequest, signal), 5000);
assert.equal(resumed, '/owner');
assert.equal(attempts, 3, 'Two transient failures must recover in one sign-in');
for (const status of [401, 403, 429]) {
  attempts = 0;
  await assert.rejects(withRequestDeadline(signal => retryStartupRead(async () => {
    attempts += 1;
    throw new ApiRequestError(status);
  }, isTransientStartupRequest, signal), 1000), { status });
  assert.equal(attempts, 1, 'Session errors and rate limits are never retried');
}
const caller = new AbortController();
attempts = 0;
const cancelled = withRequestDeadline(signal => retryStartupRead(async () => {
  attempts += 1;
  caller.abort();
  throw new ApiRequestError(503);
}, isTransientStartupRequest, signal), 5000, caller.signal);
await assert.rejects(cancelled, { name: 'AbortError' });
assert.equal(attempts, 1);
console.log('Login startup checks passed: approved destinations, delayed Render responses, retry, cancellation and session protection.');
