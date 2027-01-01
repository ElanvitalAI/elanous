'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';

type Person = { id: string; name: string; status: 'invited' | 'joined'; lastVisit: string | null };
export function ProtectPeople({ slug }: { slug: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState(false);
  const [name, setName] = useState('');
  const [days, setDays] = useState('1');
  const [link, setLink] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const path = `/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/people`;
  const load = useCallback(async () => {
    try { const result = await client.fetchJson<{ people: Person[] }>(path); setPeople(result.people); setError(false); }
    catch { setError(true); }
  }, [client, path]);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(false); setLink(null); setMessage('');
    try {
      const result = await client.fetchJson<{ link: string }>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, days: Number(days) }) });
      if (!result.link) throw new Error('missing invitation');
      setLink(result.link); setName(''); await load();
    } catch { setError(true); }
    finally { flight.current = false; setBusy(false); }
  };
  const remove = async (id: string) => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(false);
    try { await client.fetchJson(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE' }); await load(); }
    catch { setError(true); }
    finally { flight.current = false; setBusy(false); }
  };
  return <section className="space-y-4">
    <h2 className="text-xl font-semibold">{t('People with access')}</h2>
    {error && <p role="alert">{t('Could not update people. Try again.')}</p>}
    {people === null && !error && <p role="status">{t('Loading people…')}</p>}
    {people?.length === 0 && <p>{t('No people invited yet.')}</p>}
    <ul className="space-y-3">{people?.map(person => <li key={person.id} className="flex flex-wrap items-center justify-between gap-3 rounded border border-border p-3">
      <div><p className="font-medium">{person.name}</p><p>{t(person.status === 'joined' ? 'Joined' : 'Invited')} · {t('Last visit')}: {person.lastVisit ? new Date(person.lastVisit).toLocaleString() : t('No visits yet')}</p></div>
      <button className="min-h-11 rounded border border-border px-4" disabled={busy} onClick={() => void remove(person.id)}>{t('Remove')}</button>
    </li>)}</ul>
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void create(); }}>
      <label className="block">{t('Name')} <input className="block w-full rounded border border-border bg-card p-2" value={name} onChange={event => setName(event.target.value)} required maxLength={200} /></label>
      <label className="block">{t('Expires in days')} <input className="block w-full rounded border border-border bg-card p-2" type="number" min="1" max="365" required value={days} onChange={event => setDays(event.target.value)} /></label>
      <button className="min-h-11 rounded border border-border px-4" disabled={busy}>{t('Create invitation link')}</button>
    </form>
    {link && <div className="space-y-3 rounded border border-border p-3"><p>{t('This link is shown only once. Send it to one person.')}</p><p className="break-all">{link}</p>
      <div className="flex flex-wrap gap-2"><button className="min-h-11 rounded border border-border px-4" onClick={() => void navigator.clipboard.writeText(link).then(() => setMessage(t('Copied.'))).catch(() => setMessage(t('Could not copy link.')))}>{t('Copy link')}</button>
      {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && <button className="min-h-11 rounded border border-border px-4" onClick={() => void navigator.share({ url: link }).catch(() => setMessage(t('Could not share link.')))}>{t('Share link')}</button>}
      <button className="min-h-11 rounded border border-border px-4" onClick={() => { setLink(null); setMessage(''); }}>{t('Close')}</button></div>{message && <p role="status">{message}</p>}</div>}
  </section>;
}
