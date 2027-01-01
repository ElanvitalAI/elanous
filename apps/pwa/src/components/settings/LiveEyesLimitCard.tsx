'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '../providers/DaemonProvider';
import { useWords } from '../../lib/screen-words';
import { SettingsCard } from './SettingsCard';

export function LiveEyesLimitCard() {
  const { client, config } = useDaemon();
  const t = useWords();
  const [amount, setAmount] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'error'>('loading');
  useEffect(() => {
    let active = true;
    setStatus('loading');
    void client.fetchResponse('/v1/live-eyes').then(async response => {
      if (!response.ok) throw new Error('read failed');
      const data = await response.json() as { limit?: unknown };
      if (typeof data.limit !== 'number' || !Number.isFinite(data.limit) || data.limit < 0) throw new Error('invalid limit');
      if (active) { setAmount(String(data.limit)); setStatus('ready'); }
    }).catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, [client, config.baseUrl, config.token]);

  async function save() {
    const value = Number(amount);
    if (!amount.trim() || !Number.isFinite(value) || value < 0) { setStatus('error'); return; }
    setStatus('saving');
    try {
      const response = await client.fetchResponse('/v1/live-eyes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'set-limit', limit: value }) });
      if (!response.ok) throw new Error('save failed');
      setStatus('saved');
    } catch { setStatus('error'); }
  }

  return <SettingsCard title={t('Live talk daily limit')} lead={t('Talks stop when today’s spending reaches this amount.')}>
    <label htmlFor="live-eyes-limit" className="block text-sm">{t('Daily limit (USD)')}</label>
    <div className="mt-2 flex gap-2">
      <input id="live-eyes-limit" type="number" min="0" step="0.01" value={amount} onChange={event => { setAmount(event.target.value); setStatus('ready'); }} disabled={status === 'loading' || status === 'saving'} />
      <button type="button" className="btn-secondary" onClick={() => { void save(); }} disabled={status === 'loading' || status === 'saving'}>{t('Save limit')}</button>
    </div>
    {status === 'saved' ? <p role="status">{t('Daily limit saved.')}</p> : null}
    {status === 'error' ? <p role="alert">{t('Enter a non-negative amount and try again.')}</p> : null}
  </SettingsCard>;
}
