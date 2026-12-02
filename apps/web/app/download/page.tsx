import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import InstallWebApp from '@/components/web-app/InstallWebApp';

export const metadata = { title: 'Install Brandspire POS' };

export default function AppDownloadPage() {
  return <main className="shell android-download-shell">
    <div className="container">
      <header className="navbar">
        <Link className="brand-lockup" href="/">
          <WorkspaceLogo/>
          <div className="brand-copy"><strong>Brandspire POS</strong></div>
        </Link>
      </header>

      <section className="card android-download-card">
        <img src="/icons/pos-192.png" width="64" height="64" alt="" style={{borderRadius: 16}} />
        <div>
          <h1>Install Brandspire POS</h1>
          <p className="android-download-intro">Add Brandspire POS to your home screen. Billing, products, customers and reports open in the same workspace you use on the website.</p>
        </div>
        <InstallWebApp />
        <p className="android-download-warning">For offline billing, open <strong>Dashboard → Offline billing setup</strong> while connected and choose <strong>Prepare this device</strong>. Then open <strong>Create Bill</strong> and bookmark that page. Refresh preparation after stock changes and at least every 24 hours. Mic and direct printer support depend on your browser.</p>
        <p className="muted" style={{margin: 0}}>Switching from the Android APK? Sync any pending bills there before moving to the web app.</p>
      </section>
    </div>
  </main>;
}
