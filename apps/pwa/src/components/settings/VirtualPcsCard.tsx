'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SettingsCard } from './SettingsCard';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useWords } from '@/lib/screen-words';

const WIN_PCS_PATH = '/v1/win-pcs';
type GuestRow = { readonly id: string; readonly name: string; readonly state: string; readonly ours: boolean; readonly can: 'ready' | 'not-yet'; readonly why: string; readonly signedIn: boolean | null };
type PcsReport = { readonly fits: number; readonly guests: readonly GuestRow[]; readonly say: string };

function label(pc: GuestRow): string { return pc.can === 'ready' ? 'Ready for work.' : pc.why || 'Not ready.'; }
export function VirtualPcsCard() {
  const t = useWords();
  const desktop = useDesktopShell().desktop;
  const client = useOptionalDaemon()?.client;
  const [report, setReport] = useState<PcsReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const read = useCallback(async () => {
    if (!client) return;
    try {
      const response = await client.fetchResponse(WIN_PCS_PATH);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setReport(await response.json() as PcsReport); setFailed(false);
    } catch { setFailed(true); }
  }, [client]);
  useEffect(() => { void read(); }, [read]);
  const act = async (pc: GuestRow, action: 'wake' | 'sleep') => {
    if (!client) return;
    setBusy(`${pc.id}:${action}`); setFailed(false);
    try {
      const response = await client.fetchResponse(`${WIN_PCS_PATH}/${encodeURIComponent(pc.id)}/${action}`, { method: 'POST' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await read();
    } catch { setFailed(true); }
    finally { setBusy(null); }
  };
  if (!desktop) return null;
  return <SettingsCard title={t('Virtual PCs')} aria-label={t('Virtual PCs')} lead={t('Windows virtual PCs on this Mac. You can wake or sleep only the ones Elanous owns.') }>
    {failed && <p role="alert" className="text-sm text-destructive">{t('The virtual PCs could not be read. Try again.')}</p>}
    {!report && !failed && <p className="text-sm text-muted-foreground">{t('Looking at virtual PCs…')}</p>}
    {report && <>
      <p className="mb-3 text-xs text-muted-foreground">{t('{n} can fit at once', { n: report.fits })}</p>
      {report.guests.length === 0 ? <p className="text-sm text-muted-foreground">{report.say}</p> : <ul className="divide-y divide-border border-t border-border">
        {report.guests.map(pc => <li key={pc.id} className="flex flex-wrap items-center gap-3 py-3" data-pc={pc.id}>
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{pc.name}</p><p className="text-xs text-muted-foreground">{pc.state} · {pc.ours ? t('ours') : t('yours')} · {label(pc)}</p></div>
          {pc.ours && <div className="flex gap-2">{pc.state !== 'running' && <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act(pc, 'wake')}>{t('Wake')}</Button>}{pc.state === 'running' && pc.signedIn !== true && <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act(pc, 'sleep')}>{t('Sleep')}</Button>}</div>}
        </li>)}
      </ul>}
    </>}
  </SettingsCard>;
}
