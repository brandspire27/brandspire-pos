import type { Metadata } from 'next';
import SalesPortal from './SalesPortal';

export const metadata: Metadata = {
  title: 'Sales Partners | Brandspire POS',
  description: 'Apply to install Brandspire POS and track your verified installations, training and commissions.'
};

export default function SalesPage() {
  return <SalesPortal />;
}
