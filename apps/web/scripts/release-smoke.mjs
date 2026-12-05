import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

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

if (!run('TypeScript check', [join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc'), '--noEmit'])) {
  process.exit(1);
}
// Explicitly reviewed allowlist: never discover and run migration/admin/live-payment scripts.
const suites = [
  "auth-error-message",
  "login-startup",
  "language",
  "barcode",
  "product-photo-batch",
  "voice-bill-review",
  "editable-price",
  "pending-operation",
  "bill-submission",
  "printer-preferences",
  "offline-workspace",
  "offline-shell",
  "sc03-protocol",
  "sc03-checkout",
  "receipt-service-charge",
  "sales-export",
  "sales-training-watch",
  "sales-partner-code",
  "admin-access-alerts",
  "owner-referral-code"
];
const upgrades = ['1', '2'];
for (const version of upgrades) {
  run('offline-bill schema v' + version, ['--experimental-strip-types', '--import', './scripts/smoke-isolation.mjs', './scripts/offline-bill-smoke.mjs'], { LEGACY_DB_VERSION: version });
}

for (const name of suites) {
  const script = join(root, 'scripts', name + '-smoke.mjs');
  if (!existsSync(script)) {
    failures.push(name);
    console.error('[release-smoke] Missing required suite: ' + name);
    continue;
  }
  run(name, ['--experimental-strip-types', '--import', './scripts/smoke-isolation.mjs', script]);
}
if (failures.length) {
  console.error('\n[release-smoke] FAILED (' + failures.length + '): ' + failures.join(', '));
  process.exitCode = 1;
} else {
  console.log('\n[release-smoke] PASSED: ' + (suites.length + upgrades.length) + ' isolated suites; no live payments or production database.');
}
