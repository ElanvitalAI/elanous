'use client';

import { useCallback, useEffect, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

type Offer = { id: string; title: string; on: boolean; fits: boolean };
type Status = { on: boolean; unknown: boolean; occasion: string; graphs?: Offer[] };

/** The server is authoritative: a failed write must never be presented as a successful press. */
export function GuestDayCard() {
  const client = useOptionalDaemon()?.client, t = useWords();
  const [status, setStatus] = useState<Status | null>(null);
  /** Everything shown since the card was opened: what may never come back stays to be read, with its reason. */
  const [seen, setSeen] = useState<Offer[]>([]);
  const [occasion, setOccasion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const take = useCallback((next: Status) => {
    setStatus(next);
    setSeen((before) => { const now = next.graphs ?? []; return [...now, ...before.filter((one) => !one.fits && !now.some((graph) => graph.id === one.id)).map((one) => ({ ...one, on: false }))]; });
  }, []);
  const look = useCallback(async () => {
    if (!client) return;
    try {
      const response = await client.fetchResponse('/v1/guest-day', { method: 'GET' });
      if (response.status === 404) { setStatus(null); return; }
      if (!response.ok) throw new Error();
      const next = await response.json() as Status;
      take(next); if (next.on) setOccasion(next.occasion);
    } catch { setError('손님 시간 상태를 읽지 못했습니다.'); }
  }, [client, take]);
  useEffect(() => { void look(); }, [look]);
  const save = async (body: { on: boolean; occasion: string } | { graphs: string[] }) => {
    if (!client) return;
    setBusy(true); setError('');
    try {
      const response = await client.fetchResponse('/v1/guest-day', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error();
      take(await response.json() as Status);
    } catch { setError('저장하지 못했습니다. 상태를 확인해 주세요.'); await look(); }
    finally { setBusy(false); }
  };
  if (!status) return error ? <p role="alert">{error}</p> : null;
  return <SettingsCard title="손님이 와요" actions={<label className="flex min-h-11 min-w-11 items-center justify-center"><input type="checkbox" role="switch" aria-label="손님이 와요" checked={status.on} disabled={busy || (!status.on && !occasion.trim())} onChange={() => void save({ on: !status.on, occasion })} /></label>}>
    <label className="block break-words">오늘의 행사<input className="mt-2 block min-h-11 w-full min-w-0 rounded border px-2 text-base" value={occasion} disabled={busy || status.on} onChange={(event) => setOccasion(event.target.value)} /></label>
    {!status.unknown && !!seen.length && <fieldset className="min-w-0" disabled={busy}>
      <legend className="text-sm font-medium">{t('What a guest’s sentence may start')}</legend>
      <p className="mt-1 text-sm text-muted-foreground">{t('Everything else stays yours: a guest hears kindly that it is not possible here.')}</p>
      {seen.map((offer) => <label key={offer.id} className="flex min-h-11 min-w-0 items-center gap-3 break-words text-sm">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={offer.on} disabled={!offer.on && !offer.fits} onChange={() => void save({ graphs: seen.filter((one) => one.id === offer.id ? !one.on : one.on).map((one) => one.id) })} />
        <span className="min-w-0">{offer.title}{!offer.fits && <span className="block text-destructive">{t('Never started for a guest: it is not installed here, or it does more than ask and keep.')}</span>}</span>
      </label>)}
    </fieldset>}
    {status.unknown && <p role="alert">손님 시간 상태를 확인할 수 없어 안전하게 켜진 것으로 취급합니다.</p>}
    {error && <p role="alert">{error}</p>}
  </SettingsCard>;
}
