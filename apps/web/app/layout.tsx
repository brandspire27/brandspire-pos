import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { WebAppProvider } from '@/components/web-app/WebAppProvider';
import './globals.css';
import './workspace.css';

export const metadata: Metadata = {
  title: 'Brandspire POS',
  description: 'Simple Billing. Smarter Business.',
  icons: {
    icon: '/icons/pos-192.png',
    apple: '/icons/pos-180.png'
  },
  appleWebApp: { capable: true, title: 'Brandspire POS', statusBarStyle: 'default' }
};

export const viewport: Viewport = { themeColor: '#2454c6' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body><WebAppProvider>{children}</WebAppProvider></body>
    </html>
  );
}
