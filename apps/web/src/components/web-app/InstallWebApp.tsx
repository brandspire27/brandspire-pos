'use client';

import { useEffect, useState } from 'react';
import { useWebApp } from './WebAppProvider';

type Platform = 'android' | 'ios' | 'desktop';

export default function InstallWebApp() {
  const { standalone, canInstall, requestInstall } = useWebApp();
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    const ua = navigator.userAgent;
    const ios = /iPad|iPhone|iPod/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1);
    setPlatform(ios ? 'ios' : /Android/.test(ua) ? 'android' : 'desktop');
  }, []);

  async function install() {
    setBusy(true);
    setAccepted(await requestInstall());
    setBusy(false);
  }

  return <>
    <div className="hero-actions" style={{marginTop: 0}}>
      {!standalone && !accepted && canInstall && <button type="button" className="btn btn-primary android-download-button" disabled={busy} onClick={install}>{busy ? 'Opening install prompt…' : 'Install app'}</button>}
      <a className={`btn ${!canInstall || standalone ? 'btn-primary' : ''} android-download-button`} href="/app">Open workspace</a>
    </div>
    {(standalone || accepted) ? <p role="status">You can open Brandspire POS from your home screen or app list.</p> :
      <div className="android-install-instructions">
        {(!platform || platform === 'android') && <div><strong>Android · Chrome</strong><p>Tap the browser menu (⋮), then choose <b>Install app</b> or <b>Add to Home screen</b>.</p></div>}
        {(!platform || platform === 'ios') && <div><strong>iPhone or iPad · Safari</strong><p>Tap <b>Share</b>, choose <b>Add to Home Screen</b>, and tap <b>Add</b>. Enable <b>Open as Web App</b> if Safari shows that option.</p></div>}
        {(!platform || platform === 'desktop') && <div><strong>Computer · Chrome or Edge</strong><p>Use the install icon in the address bar or choose <b>Install Brandspire POS</b> from the browser menu. On Mac, Safari also offers <b>File → Add to Dock</b>.</p></div>}
      </div>}
  </>;
}
