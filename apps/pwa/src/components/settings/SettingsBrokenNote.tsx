'use client';
// SETTINGS-REPAIRED-AT-THE-START — the settings file was found damaged (a power cut): said once at the top of the settings, nothing to press.
import { useEffect, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useKorean, useWords } from '@/lib/screen-words';

interface Health { readonly unreadable: boolean; readonly brokenAt: number | null }

export function SettingsBrokenNote() {
  const t = useWords(), korean = useKorean(), client = useOptionalDaemon()?.client ?? null;
  const [health, setHealth] = useState<Health | null>(null);
  // An older computer does not know the question: then there is no note.
  useEffect(() => {
    void (async () => { try { if (client) setHealth(await client.fetchJson<Health>('/v1/settings-health')); } catch { setHealth(null); } })();
  }, [client]);
  if (!health || (!health.unreadable && !health.brokenAt)) return null;
  const when = health.brokenAt ? new Date(health.brokenAt).toLocaleString(korean ? 'ko-KR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  return <p role="status" data-el="settings.broken" className="rounded-md border border-border p-3 text-sm">
    {health.unreadable
      ? t('The settings file cannot be read, and there is no earlier copy of it. Elanous runs with its default settings, and bots stay stopped. The damaged file has not been deleted.')
      : t('The settings file was found damaged on {when}, for example after a power cut. Please check that your settings are as you left them. The damaged file is kept beside it for two weeks.', { when })}
  </p>;
}
