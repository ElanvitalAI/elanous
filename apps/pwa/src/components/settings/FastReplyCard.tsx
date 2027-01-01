'use client';

import { useContext, useEffect, useState } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { PlainError } from '@/components/shell/PlainError';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

export function FastReplyCard({ connection }: { connection?: { baseUrl: string; token?: string } } = {}) {
  const t = useWords();
  const daemon = useContext(DaemonContext);
  const baseUrl = connection?.baseUrl ?? daemon?.config.baseUrl ?? '';
  const token = connection?.token ?? daemon?.config.token ?? '';
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setEnabled(null);
    setError('');
    if (!baseUrl) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/config/chat-fast-path`, {
          signal: controller.signal,
          credentials: 'same-origin',
          ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as { enabled: boolean };
        if (!controller.signal.aborted) setEnabled(data.enabled);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => controller.abort();
  }, [baseUrl, token]);

  const toggle = async (next: boolean) => {
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/config/chat-fast-path`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ enabled: next }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { enabled: boolean };
      setEnabled(data.enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard data-testid="fast-reply-card" title={t('Quick answers to short questions')}>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={enabled ?? false} disabled={enabled === null || saving}
          onChange={(event) => { void toggle(event.target.checked); }} aria-label={t('Quick answers on or off')} />
        <span>
          {enabled === null ? (error ? t('Not known') : t('Loading…')) : enabled ? t('On') : t('Off')}
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {t('Greetings and short questions are answered first without tools. When it has to look something up, it asks «Shall I check?»')}
          </span>
        </span>
      </label>
      {error && <PlainError raw={error}>{t('Could not reach this setting. Try again in a moment.')}</PlainError>}
    </SettingsCard>
  );
}
