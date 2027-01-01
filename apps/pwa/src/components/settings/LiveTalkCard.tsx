'use client';

import { useEffect, useRef, useState } from 'react';
import { useOptionalDaemon } from '../providers/DaemonProvider';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useWords } from '../../lib/screen-words';
import { LIVE_PATH, type LiveAbout } from '../../lib/live-eyes/talk';
import { SettingsCard } from './SettingsCard';

type Result = 'available' | 'saved' | 'unavailable' | 'invalid' | 'missing' | 'unknown';
const messages: Record<Result, string> = {
  available: 'This key can use live talk.',
  saved: 'This key is saved for live talk.',
  unavailable: 'This key cannot use the live model. Check model access in your OpenAI account.',
  invalid: 'OpenAI did not accept this key. Check it and try again.',
  missing: 'No OpenAI key was found. Paste one to check it.',
  unknown: 'Could not check or save the key. Try again later.',
};

export function LiveTalkCard() {
  const t = useWords();
  const daemon = useOptionalDaemon();
  const [result, setResult] = useState<Result | 'checking' | null>(null);
  const [price, setPrice] = useState<LiveAbout | null>(null);
  const sequence = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    let alive = true;
    setPrice(null);
    if (daemon && typeof daemon.client.fetchJson === 'function') void daemon.client.fetchJson<LiveAbout>(LIVE_PATH).then(row => {
      if (alive && Number.isFinite(row?.perMinute) && row.perMinute >= 0 && Number.isFinite(row?.limit) && row.limit >= 0) setPrice(row);
    }, () => undefined);
    return () => { alive = false; sequence.current++; };
  }, [daemon]);
  async function check(key?: string) {
    if (pending.current) return;
    const id = ++sequence.current;
    if (!daemon) { setResult('unknown'); return; }
    pending.current = true;
    setResult('checking');
    try {
      const reply = await daemon.client.fetchJson<{ result?: unknown }>(LIVE_PATH, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'check-key', ...(key === undefined ? {} : { key }) }),
      });
      if (id !== sequence.current) return;
      const checked = reply?.result === 'available' || reply?.result === 'unavailable' || reply?.result === 'invalid' || reply?.result === 'missing' ? reply.result : 'unknown';
      if (checked === 'available' && key !== undefined) {
        const saved = await daemon.client.fetchJson<{ stored?: unknown }>('/v1/config/secrets', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'OPENAI_API_KEY', value: key.trim() }),
        });
        if (id === sequence.current) setResult(saved?.stored === true ? 'saved' : 'unknown');
      } else setResult(checked);
    } catch { if (id === sequence.current) setResult('unknown'); }
    finally { pending.current = false; }
  }
  return (
    <SettingsCard title={t('Live talk')} lead={t('Paste your OpenAI key to check and save it without starting a paid talk.')}>
      {price ? <p className="text-sm">{t('About ${price} a minute, at most ${limit} a day.').replace('${price}', `$${price.perMinute.toFixed(2)}`).replace('${limit}', `$${price.limit.toFixed(2)}`)}</p> : <p className="text-sm">{t('Price is unavailable. Try again later.')}</p>}
      <label className="block space-y-1 text-sm">
        <span>{t('Paste an OpenAI key to set up live talk')}</span>
        <Input type="password" autoComplete="off" data-el="live.key" disabled={!price || result === 'checking'} onPaste={(event) => { event.preventDefault(); void check(event.clipboardData.getData('text')); }} onChange={() => { sequence.current++; setResult(null); }} />
      </label>
      <Button type="button" variant="outline" onClick={() => void check()} disabled={result === 'checking'}>{t('Check the key already saved')}</Button>
      {result && <p role="status" data-el="live.key-result" className="text-sm">{t(result === 'checking' ? 'Checking model access…' : messages[result])}</p>}
    </SettingsCard>
  );
}
