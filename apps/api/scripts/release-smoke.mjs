import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
// Do not inherit production credentials, URLs, proxy settings or NODE_OPTIONS.
const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|SYSTEMDRIVE)$/i;
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
Object.assign(environment, {
  NODE_ENV: 'test', TZ: 'UTC', CI: 'true', NEXT_TELEMETRY_DISABLED: '1',
  APP_ENV: 'development', FIREBASE_PROJECT_ID: 'test',
  TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: 'test',
  API_PUBLIC_URL: 'https://api.example.test', WEB_URL: 'https://web.example.test',
  CASHFREE_ENV: 'sandbox', CASHFREE_CLIENT_ID: 'test-client', CASHFREE_CLIENT_SECRET: 'test-secret'
});
const failures = [];
function run(label, args, extraEnvironment = {}) {
  console.log('\n[release-smoke] ' + label);
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...environment, ...extraEnvironment },
    stdio: 'inherit',
    timeout: 120_000,
    windowsHide: true
  });
  if (result.error || result.signal || result.status !== 0) {
    failures.push(label);
    console.error('[release-smoke] FAILED: ' + label +
      (result.error ? ' (' + result.error.message + ')' : ' (exit ' + result.status + ')'));
    return false;
  }
  return true;
}

if (!run('Build API before testing compiled services', [require.resolve('@nestjs/cli/bin/nest.js'), 'build'])) {
  process.exit(1);
}
// Explicitly reviewed allowlist: never discover and run migration/admin/live-payment scripts.
const suites = [
  "security-middleware",
  "identity-access",
  "pos-access-http",
  "db-migrate",
  "pos-billing",
  "pos-billing-race",
  "pos-mutations",
  "pos-entitlement",
  "editable-price",
  "service-charge",
  "pos-assist",
  "billing-missing-products",
  "assist-config",
  "product-photo",
  "business-insights",
  "cashfree-orders",
  "cashfree-webhook-http",
  "installation-payments",
  "sales-core",
  "sales-operations",
  "admin-access-alerts",
  "owner-referral",
  "backup-restore"
];

for (const name of suites) {
  const script = join(root, 'scripts', name + '-smoke.mjs');
  if (!existsSync(script)) {
    failures.push(name);
    console.error('[release-smoke] Missing required suite: ' + name);
    continue;
  }
  run(name, ['--import', './scripts/smoke-isolation.mjs', script]);
}
if (failures.length) {
  console.error('\n[release-smoke] FAILED (' + failures.length + '): ' + failures.join(', '));
  process.exitCode = 1;
} else {
  console.log('\n[release-smoke] PASSED: ' + (suites.length) + ' isolated suites; no live payments or production database.');
}
