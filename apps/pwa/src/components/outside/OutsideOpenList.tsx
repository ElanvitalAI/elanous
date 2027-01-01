'use client';

// OUTSIDE-TERMINAL — what is open from outside right now, and one press that ends it. Its page opens from the notice «밖에서 터미널이 열렸어요»; the
// settings show the same list. It says «nothing is open» only when the computer said so, never because it could not be asked.
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageFrame } from '@/components/shell/PageFrame';
import { Button } from '@/components/ui/button';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useLookingAt } from '@/lib/notices';
import { useKorean, useWords } from '@/lib/screen-words';

export interface OutsideOpen { readonly id: string; readonly since: number; readonly endsAt: number; readonly computer: string; readonly typing: boolean }
const PATH = '/v1/outside-terminal', LOOK_MS = 3_000;

export function OutsideOpenList({ lookMs = LOOK_MS }: { readonly lookMs?: number }) {
  const client = useOptionalDaemon()?.client, t = useWords(), korean = useKorean();
  const [open, setOpen] = useState<readonly OutsideOpen[] | null>(null), [unread, setUnread] = useState(false), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const asked = useRef(0);
  const look = useCallback(async () => {
    if (!client) return;
    const mine = ++asked.current;
    let rows: readonly OutsideOpen[] | null = null;
    try { const said = await client.fetchJson<{ open?: OutsideOpen[] }>(PATH); rows = Array.isArray(said.open) ? said.open : null; } catch { /* said below */ }
    if (mine !== asked.current) return;
    setUnread(!rows); if (rows) setOpen(rows); if (rows?.length === 0) setFailed(false);
  }, [client]);
  useEffect(() => {
    setOpen(null); void look();
    const timer = setInterval(() => { if (!document.hidden) void look(); }, lookMs); // wait-reason: what is open changes while this page is looked at
    return () => { asked.current++; clearInterval(timer); };
  }, [look, lookMs]);
  const end = async (body: { id?: string }) => {
    if (!client) return;
    setBusy(true); setFailed(false);
    try { const said = await client.fetchJson<{ ok?: boolean }>(`${PATH}/end`, { method: 'POST', body: JSON.stringify(body) }); if (said.ok !== true) setFailed(true); } catch { setFailed(true); }
    await look(); setBusy(false);
  };
  const time = (at: number) => new Intl.DateTimeFormat(korean ? 'ko' : 'en', { hour: 'numeric', minute: '2-digit' }).format(at);
  const line = 'text-sm text-muted-foreground', press = 'max-sm:h-11';
  return <div className="space-y-3" data-el="outside.open">
    {unread && <p role="alert" className="text-sm">{t('What is open could not be read. Check that Elanous is running on your computer.')}</p>}
    {failed && <p role="alert" className="text-sm">{t('It could not be ended and may still be open. Try again.')}</p>}
    {!open && !unread && <p className={line}>{t('Loading…')}</p>}
    {open?.length === 0 && !unread && <p className={line}>{t('Nothing is open from outside.')}</p>}
    {!!open?.length && <>
      <ul className="space-y-3">{open.map((one) => <li key={one.id} className="flex items-center gap-3 rounded-lg border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">{one.computer || t('Unknown computer')}</p>
          <p className={line}>{t('Opened {from}, ends by itself {to}', { from: time(one.since), to: time(one.endsAt) })}</p>
          <p className={line}>{t(one.typing ? 'Can type' : 'Only looking')}</p>
        </div>
        {open.length > 1 && <Button variant="outline" className={press} disabled={busy} onClick={() => void end({ id: one.id })}>{t('End this one')}</Button>}
      </li>)}</ul>
    </>}
    {/* Also when the list cannot be read: whoever is afraid can still press. */}
    {(!!open?.length || unread) && <Button variant="destructive" className="w-full max-sm:h-11" data-el="outside.end-all" disabled={busy} onClick={() => void end({})}>{t('End all')}</Button>}
  </div>;
}

export function OutsidePage() {
  const t = useWords();
  useLookingAt('outside-terminal');
  return <PageFrame title={t('Terminals open from outside')} lead={t('If this was not you, end it here.')}><OutsideOpenList /></PageFrame>;
}
