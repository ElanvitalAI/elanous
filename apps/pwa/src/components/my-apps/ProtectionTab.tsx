'use client';

import { useEffect, useRef, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { useWords } from '@/lib/screen-words';

type Environment = 'preview' | 'live';
type Status = { enabled: boolean; environment: Environment; lockoutMs: number; lockedVisitors: number };
type Protection = Record<Environment, Status>;

function validStatus(value: unknown, environment: Environment): value is Status {
  if (!value || typeof value !== 'object') return false;
  const status = value as Partial<Status>;
  return status.environment === environment && typeof status.enabled === 'boolean'
    && Number.isSafeInteger(status.lockoutMs) && status.lockoutMs! > 0
    && Number.isSafeInteger(status.lockedVisitors) && status.lockedVisitors! >= 0;
}

export function ProtectionTab({ slug, client }: { slug: string; client: DaemonClient }) {
  const t = useWords();
  const [protection, setProtection] = useState<Protection | null>(null);
  const [passwords, setPasswords] = useState<Record<Environment, string>>({ preview: '', live: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState<Environment | null>(null);
  const [notice, setNotice] = useState(false);
  const inFlight = useRef(false);
  const path = `/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}`;
  useEffect(() => {
    let current = true;
    setLoading(true); setError(false); setProtection(null);
    void client.fetchJson<{ app?: { protection?: Protection } }>(path).then(response => {
      const next = response.app?.protection;
      if (!next || !validStatus(next.preview, 'preview') || !validStatus(next.live, 'live')) throw new Error('invalid protection status');
      if (current) setProtection(next);
    }).catch(() => { if (current) setError(true); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [client, path]);
  const change = async (environment: Environment, enabled: boolean) => {
    if (inFlight.current || (enabled && !passwords[environment])) return;
    inFlight.current = true; setSaving(environment); setError(false); setNotice(false);
    try {
      const response = await client.fetchJson<{ protection?: Status }>(`${path}/protect`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(enabled ? { environment, password: passwords[environment] } : { environment, enabled: false }),
      });
      if (!validStatus(response.protection, environment) || response.protection.enabled !== enabled) throw new Error('unconfirmed protection');
      setProtection(current => current ? { ...current, [environment]: response.protection! } : current);
      setPasswords(current => ({ ...current, [environment]: '' }));
      setNotice(true);
    } catch { setError(true); }
    finally { inFlight.current = false; setSaving(null); }
  };
  if (loading) return <p role="status">{t('Loading apps…')}</p>;
  if (!protection) return <p role="alert">{t('Could not load protection.')}</p>;
  return <div className="mt-3 space-y-4">
    {(['preview', 'live'] as const).map(environment => <section key={environment} className="space-y-3 rounded border border-border p-4">
      <h3 className="font-semibold">{t(environment === 'preview' ? 'Preview protection' : 'Live protection')}</h3>
      <p>{t(protection[environment].enabled ? 'Protection is on.' : 'Protection is off.')}</p>
      <p>{t('Locked visitors: {count}', { count: String(protection[environment].lockedVisitors) })}</p>
      <p>{t('Lockout duration: {seconds} seconds', { seconds: String(Math.ceil(protection[environment].lockoutMs / 1000)) })}</p>
      <form onSubmit={event => { event.preventDefault(); void change(environment, true); }} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-col gap-1">{t('Password')}<input type="password" autoComplete="new-password" value={passwords[environment]}
          onChange={event => setPasswords(current => ({ ...current, [environment]: event.target.value }))} className="rounded border border-border bg-card px-3 py-2" /></label>
        <button type="submit" disabled={saving !== null || !passwords[environment]} className="min-h-11 rounded border border-border px-4 disabled:opacity-50">{t(saving === environment ? 'Saving…' : 'Set password')}</button>
        <button type="button" onClick={() => void change(environment, false)} disabled={saving !== null || !protection[environment].enabled} className="min-h-11 rounded border border-border px-4 disabled:opacity-50">{t('Clear protection')}</button>
      </form>
    </section>)}
    {error && <p role="alert">{t('Could not change protection. Try again.')}</p>}
    {notice && <p role="status">{t('Protection updated.')}</p>}
  </div>;
}
