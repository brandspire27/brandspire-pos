import type { ReactNode } from 'react';
import AdminAccessAlerts from './alerts/admin-access-alerts';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <>{children}<AdminAccessAlerts /></>;
}
