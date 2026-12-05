'use client';

import { useEffect, useRef, useState } from 'react';
import { salesError, salesRequest, type TrainingItem } from './sales-api';
import { watchedPercentage } from './training-watch';
import styles from './portal.module.css';

type Player = { item: TrainingItem; url: string; sessionId: string };

export default function PartnerTraining() {
  const [items, setItems] = useState<TrainingItem[] | null>(null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState('initial');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const video = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    let active = true;
    void salesRequest<{ items: TrainingItem[] }>('/training').then(result => {
      if (active) setItems(result.items);
    }).catch(reason => {
      if (active) setError(salesError(reason, 'Could not load the training list.'));
    }).finally(() => { if (active) setBusy(''); });
    return () => { active = false; };
  }, [loadAttempt]);

  async function open(item: TrainingItem) {
    if (busy) return;
    setBusy(item.id);
    setError('');
    setMessage('');
    setPlayer(null);
    setProgress(0);
    try {
      const result = await salesRequest<{ url: string; sessionId: string }>(`/training/${encodeURIComponent(item.id)}/play`, { method: 'POST' });
      if (new URL(result.url).protocol !== 'https:') throw new Error('The training video link is unavailable.');
      setPlayer({ item, ...result });
    } catch (reason) { setError(salesError(reason, 'Could not open this training video.')); }
    finally { setBusy(''); }
  }

  function played() {
    const element = video.current;
    return element ? watchedPercentage(element.played, element.duration) : 0;
  }

  async function complete() {
    if (!player || busy || played() < 95) return;
    setBusy(player.item.id);
    setError('');
    try {
      await salesRequest(`/training/${encodeURIComponent(player.item.id)}/complete`, {
        method: 'POST', body: JSON.stringify({ sessionId: player.sessionId })
      });
      setItems(current => current?.map(item => item.id === player.item.id ? { ...item, completedAt: new Date().toISOString() } : item) ?? null);
      setMessage(`Training complete: ${player.item.title}.`);
      setPlayer(null);
    } catch (reason) { setError(salesError(reason, 'Could not save your training progress.')); }
    finally { setBusy(''); }
  }

  const remaining = items?.filter(item => item.required && !item.completedAt).length ?? 0;
  return <section className={styles.section} id="training" aria-labelledby="sales-training-title" aria-busy={busy === 'initial'}>
    <div className={styles.sectionHead}><h2 id="sales-training-title">Training</h2><p>{remaining ? `Complete ${remaining} required ${remaining === 1 ? 'video' : 'videos'} before new installations can be credited.` : 'Review the videos from Brandspire and keep your training up to date.'}</p></div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className={styles.success} role="status">{message}</p>}
    {busy === 'initial' && <p role="status">Loading training…</p>}
    {!items && error && <button type="button" className="btn" onClick={() => { setBusy('initial'); setError(''); setLoadAttempt(attempt => attempt + 1); }}>Retry training</button>}
    {items?.length === 0 && <p className={styles.empty}>No training videos have been published yet.</p>}
    {!!items?.length && <ul className={styles.plainList}>{items.map(item => <li className={styles.listRow} key={item.id}>
      <div><strong>{item.title}</strong><p>{item.description}</p></div>
      <div className={styles.actions}>
        <span className={item.completedAt ? styles.goodStatus : item.required ? styles.attentionStatus : styles.status}>{item.completedAt ? 'Completed' : item.required ? 'Required' : 'Optional'}</span>
        <button type="button" className="btn" aria-label={`${item.completedAt ? 'Watch again' : 'Watch'} ${item.title}`} disabled={!!busy} onClick={() => void open(item)}>{busy === item.id ? 'Opening…' : item.completedAt ? 'Watch again' : 'Watch'}</button>
      </div>
    </li>)}</ul>}
    {player && <div className={styles.player}>
      <div className={styles.listRow}><h3>{player.item.title}</h3><button type="button" className="btn" disabled={!!busy} onClick={() => setPlayer(null)}>Close video</button></div>
      <video ref={video} key={player.sessionId} src={player.url} controls playsInline preload="metadata" aria-label={player.item.title}
        onTimeUpdate={() => setProgress(played())} onEnded={() => setProgress(played())}
        onError={() => setError('The video could not play. Open it again to retry.')}/>
      {!player.item.completedAt && <div className={styles.actions}>
        <label className={styles.progress}>Watched {Math.floor(progress)}%<progress value={progress} max={100}/></label>
        <button type="button" className="btn btn-primary" disabled={progress < 95 || !!busy} onClick={() => void complete()}>{busy ? 'Saving…' : 'Confirm training complete'}</button>
      </div>}
    </div>}
  </section>;
}
