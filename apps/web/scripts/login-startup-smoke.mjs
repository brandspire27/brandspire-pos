import assert from 'node:assert/strict';
import { withRequestDeadline } from '../src/lib/request-deadline.ts';
import { workspaceRoute } from '../src/lib/workspace-route.ts';

for (const route of ['/admin', '/owner', '/staff', '/auth/status', '/auth/login']) {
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
console.log('Login startup checks passed: allowed workspace destinations, startup pages, bounded waits, cancellation and immediate successful reads.');
