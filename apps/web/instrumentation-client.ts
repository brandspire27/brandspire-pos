import { wakeApiForSignIn } from './src/lib/api-startup';

// Start connecting before React restores the saved sign-in on these entry pages.
const entryPages = new Set(['/', '/app', '/auth/login', '/owner', '/staff', '/admin', '/sales']);

function connectOnEntry() {
  const pathname = window.location.pathname.replace(/\/$/, '') || '/';
  if (entryPages.has(pathname)) wakeApiForSignIn();
}

if (typeof window !== 'undefined') {
  connectOnEntry();
  window.addEventListener('focus', connectOnEntry);
}
