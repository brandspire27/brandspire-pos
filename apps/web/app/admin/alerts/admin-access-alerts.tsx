'use client';

import { onAuthStateChanged } from 'firebase/auth';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminDate, adminRequest } from '@/lib/admin-api';
import { getFirebaseAuth } from '@/lib/firebase';
import { withRequestDeadline } from '@/lib/request-deadline';
import { desktopAlertsSupported, playAccessAlertRing, vibrateAccessAlert } from './alert-effects';
import {
  initialAlertState, markAlertsDelivered, markAlertsRead, parseAlertState, undeliveredAlerts, unreadAlerts,
  type AccessAlert, type AccessAlertFeed, type AlertState
} from './alert-state';
import styles from './admin-access-alerts.module.css';

const REFRESH_MS = 30_000;
const reviewUrl = (kind: AccessAlert['kind']) => kind === 'OWNER' ? '/admin#applications' : '/admin/sales#sales-partners-heading';
export const OWNER_REVIEW_EVENT = 'bsp-review-owner-access';

export default function AdminAccessAlerts() {
  const [uid, setUid] = useState<string>();
  useEffect(() => {
    try {
      return onAuthStateChanged(getFirebaseAuth(), user => setUid(user?.uid));
    } catch {
      // Pages handle their own sign-in errors.
    }
  }, []);
  return uid ? <AlertDrawer key={uid} uid={uid} /> : null;
}

function AlertDrawer({ uid }: { uid: string }) {
  const storageKey = `bsp-admin-access-alerts:${uid}`;
  const [feed, setFeed] = useState<AccessAlertFeed | null>(null);
  const [state, setState] = useState<AlertState | null>(null);
  const [open, setOpen] = useState(false);
  const [connectionLost, setConnectionLost] = useState(false);
  const [ringEnabled, setRingEnabled] = useState(false);
  const [message, setMessage] = useState('');
  const cached = useRef<AlertState | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const audio = useRef<AudioContext | null>(null);
  const stopTones = useRef<(() => void) | null>(null);
  const vibrated = useRef(false);
  const armed = useRef(false);
  const mounted = useRef(false);
  const notification = useRef<Notification | null>(null);

  const stop = useCallback(() => {
    stopTones.current?.();
    stopTones.current = null;
    if (vibrated.current) navigator.vibrate(0);
    vibrated.current = false;
  }, []);

  const stopAll = useCallback(() => {
    armed.current = false;
    stop();
    if (audio.current && audio.current.state !== 'closed') void audio.current.close().catch(() => undefined);
    audio.current = null;
    notification.current?.close();
  }, [stop]);

  const signal = useCallback((latest: AccessAlertFeed, current: AlertState) => {
    let next = current;
    const ringAlerts = armed.current ? undeliveredAlerts(latest, current) : [];
    if (ringAlerts.length > 0) {
      stop();
      if (audio.current?.state === 'running') stopTones.current = playAccessAlertRing(audio.current);
      vibrated.current = vibrateAccessAlert();
      if (stopTones.current || vibrated.current) next = markAlertsDelivered(next, ringAlerts);
    }
    if (document.hidden && current.desktopEnabled && desktopAlertsSupported() && Notification.permission === 'granted') {
      const alerts = undeliveredAlerts(latest, current, 'desktopKeys');
      if (alerts.length === 0) return next;
      try {
        const desktopAlert = new Notification('Brandspire POS · Access requests', {
          body: alerts.length === 1 ? 'One new access request is ready for review.' : `${alerts.length} new access requests are ready for review.`,
          tag: 'bsp-admin-access-requests',
          silent: true
        });
        desktopAlert.onclick = () => {
          window.focus();
          desktopAlert.close();
          setOpen(true);
        };
        notification.current = desktopAlert;
        next = markAlertsDelivered(next, alerts, 'desktopKeys');
      } catch {
        // Some mobile browsers only support push notifications through a service worker.
      }
    }
    return next;
  }, [stop]);

  const update = useCallback(async (change: (value: AlertState | null) => AlertState | null) => {
    const apply = () => {
      if (!mounted.current) return;
      let previous = cached.current;
      try {
        previous = parseAlertState(window.localStorage.getItem(storageKey)) ?? previous;
      } catch { /* This tab still works when browser storage is unavailable. */ }
      const next = change(previous);
      if (next && next !== previous) {
        try { window.localStorage.setItem(storageKey, JSON.stringify(next)); }
        catch { /* Keep the current tab state. */ }
      }
      cached.current = next;
      setState(next);
    };
    // With Web Locks, two tabs cannot both claim the same ring/desktop alert.
    if (navigator.locks) await navigator.locks.request(storageKey, apply);
    else apply();
  }, [storageKey]);

  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    let authorizationLost = false;
    let fetching = false;
    async function refresh() {
      if (stopped || fetching || authorizationLost || !navigator.onLine) return;
      fetching = true;
      try {
        const response = await withRequestDeadline(signal =>
          adminRequest<{ success: true; data: AccessAlertFeed }>('/access-alerts', { signal, cache: 'no-store' }), 20_000);
        if (stopped) return;
        const latest = response.data;
        await update(previous => {
          if (stopped) return previous;
          return signal(latest, previous ?? initialAlertState(latest.checkedAt));
        });
        if (stopped) return;
        setFeed(latest);
        setConnectionLost(false);
      } catch (error) {
        if (stopped) return;
        if (error instanceof Error && error.message === 'ADMIN_SESSION_EXPIRED') {
          authorizationLost = true;
          stopAll();
          setFeed(null);
        } else {
          setConnectionLost(true);
        }
      } finally {
        fetching = false;
      }
    }
    const syncStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      cached.current = parseAlertState(event.newValue);
      setState(cached.current);
    };
    const markOffline = () => setConnectionLost(true);
    const interval = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', markOffline);
    window.addEventListener('storage', syncStorage);
    void refresh();
    return () => {
      stopped = true;
      mounted.current = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', markOffline);
      window.removeEventListener('storage', syncStorage);
      stopAll();
    };
  }, [signal, stopAll, storageKey, update]);

  if (!feed || !state) return null;

  async function toggleRing() {
    setMessage('');
    if (armed.current) {
      armed.current = false;
      stop();
      setRingEnabled(false);
      return;
    }
    try {
      if (typeof AudioContext === 'function') {
        audio.current ??= new AudioContext();
        if (audio.current.state === 'suspended') await audio.current.resume();
      }
    } catch { /* Device vibration can still be used. */ }
    if (!mounted.current) return;
    if (audio.current?.state !== 'running' && typeof navigator.vibrate !== 'function') {
      setMessage('This browser can show access alerts here, but ring and vibration are unavailable.');
      return;
    }
    armed.current = true;
    setRingEnabled(true);
  }

  async function toggleDesktop() {
    if (!state) return;
    setMessage('');
    if (state.desktopEnabled && Notification.permission === 'granted') {
      notification.current?.close();
      await update(previous => previous && ({ ...previous, desktopEnabled: false }));
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (!mounted.current) return;
      if (permission !== 'granted') {
        setMessage('Desktop alerts are blocked. You can change notification permission in your browser.');
        return;
      }
      await update(previous => previous && ({ ...previous, desktopEnabled: true }));
    } catch {
      if (mounted.current) setMessage('Desktop alerts are unavailable in this browser.');
    }
  }

  const unread = new Set(unreadAlerts(feed, state).map(item => item.key));
  function markRead(key?: string) {
    if (!feed) return;
    void update(previous => previous && markAlertsRead(previous, feed, key));
  }

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function review(kind: AccessAlert['kind'], key?: string) {
    if (key) markRead(key);
    window.dispatchEvent(new Event(kind === 'OWNER' ? OWNER_REVIEW_EVENT : 'bsp-review-sales-access'));
    setOpen(false);
  }

  return (
    <div className={styles.alerts} onKeyDown={event => {
      if (event.key === 'Escape' && open) { event.stopPropagation(); close(); }
    }}>
      <button ref={trigger} className={styles.trigger} type="button" aria-expanded={open} aria-controls="admin-access-inbox"
        onClick={() => setOpen(value => !value)}>
        <span aria-hidden="true">🔔</span> Access alerts
        {unread.size > 0 && <span className={styles.badge} role="status" aria-label={`${unread.size} unread requests`}>{unread.size}</span>}
      </button>
      {open && <section id="admin-access-inbox" aria-labelledby="admin-access-title" className={styles.drawer}>
        <header className={styles.heading}>
          <div><h2 id="admin-access-title">Access requests</h2><p>{feed.pendingCount} awaiting review</p></div>
          <button type="button" className={styles.close} aria-label="Close access alerts" onClick={close}>×</button>
        </header>
        {connectionLost && <p className={styles.warning} role="status">Updates paused. Reconnecting when the service is available.</p>}
        <div className={styles.controls}>
          <button type="button" className="btn" onClick={() => void toggleRing()} aria-pressed={ringEnabled}>
            {ringEnabled ? 'Mute ring & vibration' : 'Enable ring & vibration'}
          </button>
          {desktopAlertsSupported() && <button type="button" className="btn" onClick={() => void toggleDesktop()}>
            {state.desktopEnabled && Notification.permission === 'granted' ? 'Disable desktop alerts' : 'Enable desktop alerts'}
          </button>}
          {unread.size > 0 && <button type="button" className="btn" onClick={() => markRead()}>Mark all read</button>}
        </div>
        <p className={styles.support}>Keep Admin open for alerts. Sound and vibration depend on this device.</p>
        {message && <p className={styles.warning} role="status">{message}</p>}
        {feed.items.length > 0 ? (
          <ul className={styles.requests}>
            {feed.items.map(item => (
              <li key={item.key}>
                <Link className={styles.item} href={reviewUrl(item.kind)} onClick={() => review(item.kind, item.key)}>
                  <span><strong>{item.label}</strong><small>{item.kind === 'OWNER' ? 'Owner application' : 'Sales Partner application'} · {adminDate(item.createdAt)}</small></span>
                  {unread.has(item.key) && <span className={styles.new}>New</span>}
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className={styles.empty}>No requests waiting for review.</p>}
        {feed.pendingCount > feed.items.length && <p className={styles.support}>Showing the latest {feed.items.length} requests.</p>}
        <footer className={styles.controls}>
          <Link href={reviewUrl('OWNER')} onClick={() => review('OWNER')}>Review Owner applications</Link>
          <Link href={reviewUrl('SALES')} onClick={() => review('SALES')}>Review Sales Partners</Link>
        </footer>
      </section>}
    </div>
  );
}
