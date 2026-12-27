'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import type { OfficeDataSource, OfficeSnapshot } from '../../lib/office-data';

const label = (key: string) => chatCardLabel(`view.office.${key}`);
export function OfficeView({ source }: { source: OfficeDataSource }) {
  const [snapshot, setSnapshot] = useState<OfficeSnapshot | null>(null);
  const [error, setError] = useState('');
  const [sentence, setSentence] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const seq = ++generation.current;
    try {
      const next = await source.read();
      if (seq === generation.current) { setSnapshot(next); setError(''); }
    } catch { if (seq === generation.current) { setSnapshot(null); setError('loadError'); } }
  }, [source]);
  useEffect(() => { setSnapshot(null); void load(); return () => { generation.current++; }; }, [load]);
  const submit = async () => {
    if (submitting.current || !sentence.trim() || !snapshot?.jobsAvailable) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      const job = await source.start(sentence.trim());
      // Keep the receipt visible even if the following ledger refresh is delayed.
      setSnapshot(previous => previous && ({ ...previous, jobs: [job, ...previous.jobs.filter(row => row.id !== job.id)] }));
      setSentence('');
    } catch { setError('sendError'); }
    finally { submitting.current = false; setBusy(false); }
  };
  return <section data-view-kind="office" aria-label={label('title')} className="flex flex-col gap-3 rounded-xl border border-border p-4">
    <header className="flex justify-between"><h2>{label('title')}</h2><button type="button" onClick={() => void load()} disabled={busy}>{label('refresh')}</button></header>
    {error && <p role="alert">{label(error)}</p>}
    {!snapshot && !error && <p role="status">{label('loading')}</p>}
    {snapshot && <>
      {snapshot.devices.length === 0 && <p data-office-empty="">{label('empty')}</p>}
      <table><caption>{label('devices')}</caption><thead><tr>{['devices', 'health', 'readiness', 'currentJob'].map(key => <th key={key} scope="col">{label(key)}</th>)}</tr></thead>
        <tbody>{snapshot.devices.map(device => <tr key={device.id} data-office-device={device.id}>
          <th scope="row">{device.id}</th><td>{label(device.health)}</td>
          <td><span data-office-readiness={device.readiness}>{label(device.readiness === 'needs-human' ? 'human' : device.readiness)}</span>
            {device.readiness === 'needs-human' && device.decisionId && <a href={`/home#decision-${encodeURIComponent(device.decisionId)}`}>{label('card')}</a>}</td>
          <td>{device.currentJob ?? label('unknown')}</td>
        </tr>)}</tbody></table>
      <h3>{label('jobs')}</h3>
      {!snapshot.jobsAvailable && <p role="status">{label('unavailable')}</p>}
      {snapshot.jobsAvailable && snapshot.jobs.length === 0 && <p>{label('noJobs')}</p>}
      <ul>{snapshot.jobs.map(job => <li key={job.id} data-office-job={job.id}>{job.id} · {label(['queued', 'running', 'done', 'failed'].includes(job.state) ? job.state : job.state === 'needs-human' ? 'human' : 'unknown')}</li>)}</ul>
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label>{label('sentence')}<textarea value={sentence} onChange={event => setSentence(event.target.value)} disabled={busy} /></label>
        <button type="submit" disabled={busy || !sentence.trim() || !snapshot.jobsAvailable}>{label('start')}</button>
      </form>
    </>}
  </section>;
}
