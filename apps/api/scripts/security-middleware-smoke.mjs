import assert from 'node:assert/strict';
import { createSecurityMiddleware } from '../dist/common/security/security.middleware.js';

function request(middleware, { path = '/api/auth/installation/checkout', ip = '192.0.2.1', edge, method = 'POST', authorization } = {}) {
  const headers = new Map([['x-request-id', 'test-request']]);
  let code = 200;
  let body;
  const res = {
    setHeader: (name, value) => headers.set(name.toLowerCase(), value),
    getHeader: (name) => headers.get(name.toLowerCase()),
    status: (status) => { code = status; return res; },
    json: (value) => { body = value; }
  };
  let passed = false;
  middleware({ path, method, ip, socket: {}, get: (name) => ({ 'cf-connecting-ip': edge, authorization })[name] }, res, () => { passed = true; });
  return { passed, code, headers, body };
}

const direct = createSecurityMiddleware('production', false);
const first = request(direct);
assert.equal(first.headers.get('cache-control'), 'no-store, max-age=0');
assert.match(first.headers.get('strict-transport-security'), /max-age=/);
for (let i = 1; i < 24; i++) assert.equal(request(direct).passed, true);
assert.equal(request(direct, { method: 'OPTIONS' }).passed, true);
const limited = request(direct, { path: '/API/AUTH/INSTALLATION/CHECKOUT/', edge: '192.0.2.7', authorization: 'Bearer placeholder' });
assert.equal(limited.passed, false, 'an unverified identity must not create a separate payment quota');
assert.equal(limited.code, 429);
assert.equal(limited.body.requestId, 'test-request');
assert.ok(limited.headers.get('retry-after') > 0);
assert.equal(request(direct, { ip: '192.0.2.2' }).passed, true);
assert.equal(request(direct, { path: '/api/health/ready', method: 'GET' }).passed, true);

const render = createSecurityMiddleware('production', true);
for (let i = 0; i < 24; i++) assert.equal(request(render, { edge: '198.51.100.2' }).passed, true);
assert.equal(request(render, { edge: '198.51.100.2' }).code, 429);
assert.equal(request(render, { edge: '198.51.100.3' }).passed, true, 'customers behind the same Render proxy keep independent budgets');
assert.equal(request(render, { edge: 'invalid address' }).passed, true);
console.log('API request protection passed: payment quotas, safe cache headers, stable pre-auth identity and independent Render client budgets.');
