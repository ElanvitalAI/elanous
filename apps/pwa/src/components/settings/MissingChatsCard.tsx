'use client';

// CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK — show how many non-program chats have a file on disk without a place in index.json, and restore them on one press.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { SESSIONS_MISSING_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import { SettingsCard } from './SettingsCard';

interface MissingResponse {
  readonly ok: boolean;
  readonly count?: number;
  readonly restored?: number;
  readonly error?: string;
}

export function MissingChatsCard() {
  const t = useWords();
  const client = useOptionalDaemon()?.client ?? null;
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    if (!client) return;
    try {
      const res = await client.fetchJson<MissingResponse>(SESSIONS_MISSING_PATH);
      if (res.ok && typeof res.count === 'number') {
        setCount(res.count);
        setError(null);
      } else {
        setError('Could not read the chat list.');
      }
    } catch {
      setCount(null);
      setError(null);
    }
  }, [client]);

  useEffect(() => { void read(); }, [read]);

  if (!client) return null;
  if (count === null && !error) return null;
  if (count === 0 && !error) return null;

  const showAgain = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await client.fetchJson<MissingResponse>(SESSIONS_MISSING_PATH, { method: 'POST' });
      if (res.ok && typeof res.count === 'number') {
        setCount(res.count);
      } else {
        setError('Could not show the missing chats again. Try again.');
      }
    } catch {
      setError('Could not show the missing chats again. Try again.');
    }
    setBusy(false);
  };

  return (
    <SettingsCard title={t('Missing chats')} data-el="settings.missing-chats">
      {count !== null && count > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm" data-el="settings.missing-chats.count">
            {count === 1 ? t('1 chat missing from the list') : t('{count} chats missing from the list', { count })}
          </p>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void showAgain()}>
            {busy ? t('Showing…') : t('Show again')}
          </Button>
        </div>
      )}
      {error && <p role="status" className="text-xs text-error">{t(error)}</p>}
    </SettingsCard>
  );
}
