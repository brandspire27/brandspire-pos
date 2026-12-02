'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type InstallPromptEvent = Event & {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

const WebAppContext = createContext({
  standalone: false,
  canInstall: false,
  requestInstall: async (): Promise<boolean> => false
});

export function WebAppProvider({ children }: { children: ReactNode }) {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState(false);

  useEffect(() => {
    const display = window.matchMedia('(display-mode: standalone)');
    const updateDisplay = () => setStandalone(display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
    const receivePrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
    };
    const installed = () => { setPrompt(null); setStandalone(true); };
    updateDisplay();
    display.addEventListener('change', updateDisplay);
    window.addEventListener('beforeinstallprompt', receivePrompt);
    window.addEventListener('appinstalled', installed);
    if (process.env.NODE_ENV === 'production' && window.isSecureContext && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/pos-sw.js', { scope: '/' }).catch(() => {
        // The browser install menu and online workspace remain usable.
      });
    }
    return () => {
      display.removeEventListener('change', updateDisplay);
      window.removeEventListener('beforeinstallprompt', receivePrompt);
      window.removeEventListener('appinstalled', installed);
    };
  }, []);

  async function requestInstall() {
    if (!prompt) return false;
    setPrompt(null);
    try {
      await prompt.prompt();
      return (await prompt.userChoice).outcome === 'accepted';
    } catch {
      return false;
    }
  }

  return <WebAppContext.Provider value={{ standalone, canInstall: !!prompt, requestInstall }}>{children}</WebAppContext.Provider>;
}

export function useWebApp() { return useContext(WebAppContext); }
