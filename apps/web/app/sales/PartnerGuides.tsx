import Link from 'next/link';
import styles from './portal.module.css';

const guides = [
  {
    role: 'Installation', title: 'Install the app and check the printer',
    steps: [
      'Open the official Install Brandspire POS page on the device the shop will use. Follow its home-screen instructions for Android, iPhone or desktop.',
      'Keep the device online for the first sign-in. From the dashboard, prepare this device for offline billing, then open and bookmark Create Bill. Refresh preparation after stock changes and at least every 24 hours.',
      'In Create Bill, open Printer setup & test. Choose direct Bluetooth for a supported printer or System/PDF for an installed system printer. Select the paper size and run a test print.',
      'Make a sample bill with the owner’s permission. Verify the saved total, duplicate prevention, and receipt readability. If printing fails, find the saved bill and print that receipt again.',
      'With the owner’s permission, test billing on the prepared device with the internet off. Reconnect, check the offline queue and confirm the saved bill appears in Bills.'
    ],
    href: '/download', label: 'Install Brandspire POS'
  },
  {
    role: 'Owner', title: 'Set up a shop',
    steps: [
      'Use Apply for access to register the business. Select the installation package, choose how to pay, and verify the email address.',
      'Check application status for approval and installation payment. If a payment is pending, check the original payment before starting another.',
      'After approval, sign in to the Owner workspace. Review business, GST and receipt settings. Add a product with the correct selling price, GST rate, unit and opening stock. Use a barcode when the product has one.',
      'Use Inventory when stock comes in or needs an adjustment. Use Customers for customer records and Customer Ledger for dues and collections.',
      'Create Staff logins where needed. Ask staff to sign in with those accounts on the counter device.',
      'Review sales and stock in Reports. Open Bills to find and reprint an invoice. Use Returns & Refunds to record a return against its bill.',
      'Check the plan and payment history in Subscription. Review payment status before retrying an interrupted payment.'
    ],
    href: '/auth/signup', label: 'Owner application'
  },
  {
    role: 'Staff', title: 'Run the billing counter',
    steps: [
      'Sign in with the account issued by the shop owner. Confirm the correct shop in the workspace header.',
      'Open Create Bill. Search the catalogue by product name or tap Scan to use the camera. Check the product, quantity and price before adding it.',
      'Choose a saved customer, enter their details in the bill, or continue with a walk-in customer when appropriate.',
      'For voice or photo entry, switch to AI billing. Allow mic or camera access when asked and check the suggested items and totals before saving.',
      'Choose the payment method and check any discount, service charge or due amount. Use Save only or Save & print. If printing fails, reopen the saved receipt for another copy.',
      'If the owner prepared the device for offline billing, keep it on the same browser profile. Check the sync status after the connection returns before recreating a bill.'
    ],
    href: '/printer-test', label: 'Printer setup and test'
  },
  {
    role: 'Sales Partner', title: 'Install, train and follow up',
    steps: [
      'Apply for access, verify your email, and check for Brandspire approval. Complete all required videos listed in Training.',
      'Ask the owner to enter their own details and complete the official BSP POS application. Help test the printer, billing and the device’s connection.',
      'Keep the business name and installation reference. Ask Brandspire to verify the completed installation so it can appear in your dashboard.',
      'Set your payout destination and check your payout history. A payout appears as paid after Brandspire records the completed transfer.'
    ],
    href: '/sales', label: 'Sales Partner portal'
  }
];

export default function PartnerGuides() {
  return <section className={styles.section} id="guides" aria-labelledby="sales-guides-title">
    <div className={styles.sectionHead}><h2 id="sales-guides-title">Installation and portal guides</h2><p>Use these steps when setting up a counter or showing a shop team how to get started.</p></div>
    <div className={styles.guideList}>
      {guides.map(guide => <details className={styles.guide} key={guide.role}>
        <summary><span>{guide.role}</span><strong>{guide.title}</strong></summary>
        <ol>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
        <Link className="btn" href={guide.href}>{guide.label}</Link>
      </details>)}
    </div>
  </section>;
}
