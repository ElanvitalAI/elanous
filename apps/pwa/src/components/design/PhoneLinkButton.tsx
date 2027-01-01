'use client';

/** DESIGN-LINK-BUTTON: a board on the person's phone: a link that only looks, made and ended by the person here. */
import { useCallback, useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { withProject } from '@/lib/design/design-project';
import { useWords } from '@/lib/screen-words';

const LINKS = '/v1/design/links', DAYS = [1, 7, 30] as const; // not-policy: a day, a week, a month
interface OpenLink { readonly id: string; readonly look: boolean; readonly docs?: boolean; readonly expiresAt: string }
interface Made { readonly id: string; readonly url: string; readonly qr: string }
type Client = Pick<NonNullable<ReturnType<typeof useOptionalDaemon>>['client'], 'fetchResponse'>;

export function PhoneLinkButton({ board, client: given }: { readonly board: string; readonly client?: Client }) {
  const t = useWords(), daemon = useOptionalDaemon(), client = given ?? daemon?.client;
  const [open, setOpen] = useState(false);
  if (!client) return null;
  return <>
    <button type="button" data-el="design.studio.phone-link" title={t('See it on a phone')} aria-label={t('See it on a phone')} onClick={() => setOpen(true)} className="rounded-md p-2 hover:bg-accent"><Smartphone className="h-4 w-4" /></button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('See it on a phone')}</DialogTitle>
          <DialogDescription>{t('Opens on a phone that is on the same Elanous network. It only shows the drawing.')}</DialogDescription>
        </DialogHeader>
        {open && <PhoneLinks board={board} client={client} />}
      </DialogContent>
    </Dialog>
  </>;
}

export function PhoneLinks({ board, client }: { readonly board: string; readonly client: Client }) {
  const t = useWords();
  const [days, setDays] = useState(7), [made, setMade] = useState<Made | null>(null), [links, setLinks] = useState<readonly OpenLink[]>([]);
  const [busy, setBusy] = useState(false), [copied, setCopied] = useState(false), [note, setNote] = useState('');
  const read = useCallback(async () => {
    const res = await client.fetchResponse(withProject(`${LINKS}?board=${encodeURIComponent(board)}`));
    if (res.ok) setLinks(((await res.json()) as { links: OpenLink[] }).links);
  }, [board, client]);
  useEffect(() => { void read().catch(() => setNote(t('The links could not be read.'))); }, [read, t]);
  const tell = async (body: object): Promise<Record<string, unknown> | null> => {
    setBusy(true); setNote('');
    try {
      const res = await client.fetchResponse(withProject(LINKS), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await res.json() as Record<string, unknown>;
      if (answer.ok === true) { await read(); return answer; }
      setNote(t(answer.reason === 'no-private-network' ? 'No link was made: this computer is not on a private network.' : 'That did not work. Try again.'));
    } catch { setNote(t('That did not work. Try again.')); } finally { setBusy(false); }
    return null;
  };
  const make = async (): Promise<void> => { const got = await tell({ action: 'make', board, days }); if (got) { setMade(got as unknown as Made); setCopied(false); } };
  const end = async (id: string): Promise<void> => { if (await tell({ action: 'end', id }) && made?.id === id) setMade(null); };
  return <div className="space-y-4 text-sm">
    <div className="flex items-center gap-2">
      <label className="flex flex-1 items-center gap-2">{t('How long')}
        <select data-el="design.phone-link.days" value={days} onChange={(event) => setDays(Number(event.target.value))} className="h-8 flex-1 rounded-md border border-border bg-background px-2">
          {DAYS.map((n) => <option key={n} value={n}>{t(n === 1 ? 'One day' : '{n} days', { n })}</option>)}</select></label>
      <Button type="button" size="sm" data-el="design.phone-link.make" disabled={busy} onClick={() => void make()}>{t('Make a link')}</Button>
    </div>
    {made && <div className="flex items-center gap-3 rounded-lg border border-border p-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- made here, not a file of the site */}
      <img src={made.qr} alt={t('QR code of the link')} className="size-28 rounded-md bg-white" />
      <div className="min-w-0 flex-1 space-y-2"><p className="text-xs text-muted-foreground">{t('Point the camera of the phone here, or copy the link.')}</p>
        <input readOnly data-el="design.phone-link.url" aria-label={t('Link')} value={made.url} onFocus={(event) => event.currentTarget.select()} className="h-8 w-full truncate rounded-md border border-border bg-background px-2 text-xs" />
        <Button type="button" variant="outline" size="sm" data-el="design.phone-link.copy" onClick={() => { void navigator.clipboard.writeText(made.url).then(() => setCopied(true), () => setNote(t('That did not work. Try again.'))); }}>{t(copied ? 'Copied' : 'Copy the link')}</Button></div>
    </div>}
    {links.length > 0 && <ul aria-label={t('Open links')} className="space-y-1">{links.map((one) => <li key={one.id} data-el="design.phone-link.open" className="flex items-center gap-2">
      <span className="flex-1 text-xs text-muted-foreground">{t(one.look ? 'Only looks · until {day}' : 'Can draw · until {day}', { day: one.expiresAt.slice(0, 10) })}{one.docs && ` · ${t('Documents included')}`}</span>
      <Button type="button" variant="ghost" size="sm" data-el="design.phone-link.end" disabled={busy} onClick={() => void end(one.id)}>{t('End the link')}</Button></li>)}</ul>}
    {note && <p role="alert" className="text-xs text-destructive">{note}</p>}
  </div>;
}
