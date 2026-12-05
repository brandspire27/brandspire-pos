import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { readSalesAdmin, salesAdmin, salesError } from './sales-client';
import type { TrainingVideo } from './sales-model';
import { SalesNotice, type Notice } from './sales-operations';
import styles from './sales.module.css';

const videoLimit = 25 * 1024 * 1024;

function readVideoDuration(file: File) {
  return new Promise<number>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    function dispose() {
      clearTimeout(timeout);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
    function invalidVideo() {
      dispose();
      reject(new Error('Could not read this video. Choose a playable MP4 file.'));
    }
    const timeout = setTimeout(invalidVideo, 5000);
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const duration = video.duration;
      dispose();
      if (!Number.isFinite(duration) || duration < 5 || duration > 1800) {
        reject(new Error('Choose a video between 5 seconds and 30 minutes.'));
      } else resolve(Math.floor(duration));
    };
    video.onerror = invalidVideo;
    video.src = url;
  });
}

function durationLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function SalesTrainingPanel({ refresh }: { refresh: () => Promise<void> }) {
  const [items, setItems] = useState<TrainingVideo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [required, setRequired] = useState(true);
  const [video, setVideo] = useState<{ file: File; duration: number } | null>(null);
  const [readingVideo, setReadingVideo] = useState(false);
  const [working, setWorking] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const uploadField = useRef<HTMLInputElement>(null);
  const selectedFile = useRef<File | null>(null);
  const workingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setItems((await readSalesAdmin<{ items: TrainingVideo[] }>('/training')).items);
    } catch (reason) {
      setError(salesError(reason, 'Could not load training videos.'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function chooseVideo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.item(0) ?? null;
    selectedFile.current = file;
    setVideo(null);
    setNotice(null);
    setReadingVideo(false);
    if (!file) return;
    if ((file.type && file.type !== 'video/mp4') || !/\.mp4$/i.test(file.name) || file.size > videoLimit) {
      setNotice({ kind: 'error', message: 'Choose an MP4 file up to 25 MB.' });
      event.currentTarget.value = '';
      return;
    }
    setReadingVideo(true);
    try {
      const duration = await readVideoDuration(file);
      if (selectedFile.current === file) setVideo({ file, duration });
    } catch (reason) {
      if (selectedFile.current !== file) return;
      setNotice({ kind: 'error', message: salesError(reason, 'Could not open this video.') });
      if (uploadField.current) uploadField.current.value = '';
    } finally {
      if (selectedFile.current === file) setReadingVideo(false);
    }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (workingRef.current || !video || title.trim().length < 3) return;
    workingRef.current = true;
    setWorking('upload');
    setNotice(null);
    const form = new FormData();
    form.set('title', title.trim());
    form.set('description', description.trim());
    form.set('required', String(required));
    form.set('durationSeconds', String(video.duration));
    const file = video.file.type ? video.file : new File([video.file], video.file.name, { type: 'video/mp4' });
    form.set('video', file);
    try {
      await salesAdmin('/training', { method: 'POST', body: form });
      setTitle('');
      setDescription('');
      setRequired(true);
      setVideo(null);
      selectedFile.current = null;
      if (uploadField.current) uploadField.current.value = '';
      setNotice({ kind: 'ok', message: 'Video uploaded. Publish it when partners can start watching.' });
      await load();
    } catch (reason) {
      setNotice({ kind: 'error', message: salesError(reason, 'Could not upload the video.') });
    } finally {
      workingRef.current = false;
      setWorking('');
    }
  }

  async function changeVisibility(item: TrainingVideo) {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(item.id);
    setNotice(null);
    const published = !item.published;
    try {
      await salesAdmin(`/training/${encodeURIComponent(item.id)}`, {
        method: 'PATCH', body: JSON.stringify({ published })
      });
      setItems(current => current?.map(video => video.id === item.id ? { ...video, published } : video) ?? null);
      setNotice({ kind: 'ok', message: published ? 'Video published for sales partners.' : 'Video hidden from sales partners.' });
      await Promise.all([load(), refresh()]);
    } catch (reason) {
      setNotice({ kind: 'error', message: salesError(reason, 'Could not change video visibility.') });
    } finally {
      workingRef.current = false;
      setWorking('');
    }
  }

  return <section className="admin-panel" aria-labelledby="sales-training-heading">
    <div className="admin-panel-head"><h2 id="sales-training-heading">Training videos</h2></div>
    <p className="muted">Partners must complete published required videos before you can credit their installations.</p>
    <form className={styles.reviewBox} onSubmit={upload}>
      <h3>Upload a video</h3>
      <label className={styles.field}>Title<input className="input" required maxLength={120} minLength={3} value={title} disabled={!!working} onChange={event => setTitle(event.target.value)} placeholder="Installing Brandspire POS on Android" /></label>
      <label className={styles.field}>Description<textarea className="input" value={description} maxLength={1000} rows={2} disabled={!!working} onChange={event => setDescription(event.target.value)} /></label>
      <label className={styles.field}>MP4 video · up to 25 MB<input ref={uploadField} className="input" type="file" accept=".mp4,video/mp4" required onChange={chooseVideo} disabled={!!working} /></label>
      {readingVideo && <p role="status" className="muted">Reading video…</p>}
      {video && <p className="muted">Duration {durationLabel(video.duration)}</p>}
      <label className={styles.check}><input type="checkbox" checked={required} disabled={!!working} onChange={event => setRequired(event.target.checked)} /> Required training</label>
      <button type="submit" className="btn btn-primary" disabled={!video || !!working || title.trim().length < 3}>{working === 'upload' ? 'Uploading…' : 'Upload video'}</button>
    </form>
    <SalesNotice notice={notice} />
    {error && <div className={styles.actions}><SalesNotice notice={{ kind: 'error', message: error }} /><button type="button" className="btn" onClick={() => void load()} disabled={loading}>Retry</button></div>}
    {loading && !items && <p role="status">Loading training videos…</p>}
    {items?.length === 0 && <p className="admin-empty">Upload your first training video.</p>}
    {items && items.length > 0 && <ul className={styles.history}>{items.map(item =>
      <li key={item.id}>
        <div><strong>{item.title}</strong><p className="muted">{item.description}</p>
          <small>{item.required ? 'Required' : 'Optional'} · {durationLabel(item.durationSeconds)} · {item.completedCount} completed</small></div>
        <span className="admin-status">{item.published ? 'Published' : 'Unpublished'}</span>
        <button type="button" className="btn" onClick={() => void changeVisibility(item)} disabled={!!working}>{working === item.id ? 'Saving…' : item.published ? 'Unpublish' : 'Publish'}</button>
      </li>
    )}</ul>}
  </section>;
}
