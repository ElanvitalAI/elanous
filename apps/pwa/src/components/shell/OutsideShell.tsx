'use client';

// HQ-OUTSIDE-SCREENS — the frame of the app behind the headquarters' outside door. It shows what is open there and nothing else: no page that
// would answer «not found», and no part that works on the computer itself (taking a picture of the screen, installing, settings).
import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FolderOpen, Landmark, type LucideIcon, LogOut, MessageSquare, MoreHorizontal, PenTool, SquareTerminal } from 'lucide-react';
import { toast } from 'sonner';
import { parse } from 'yaml';
import terminalPolicy from '../../../../../graphs/policies/outside-terminal.yaml';
import { onAuthRequiredEvent, setDeviceConnected } from '@/lib/auth-required';
import { opensOutside, terminalAddress } from '@/lib/hq-outside-rules';
import { lookAtDoor } from '@/lib/outside-lock';
import { useScreenKeyboard } from '@/lib/use-screen-keyboard';
import { useWords } from '@/lib/screen-words';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { OutsideLock } from './OutsideLock';

interface Place { readonly part: string; readonly label: string; readonly icon: LucideIcon; readonly href: string; /** A page outside the app's own frame: it is loaded anew. */ readonly whole?: boolean }
const PLACES: readonly Place[] = [
  { part: 'chat', label: 'Chat', icon: MessageSquare, href: '/chat' },
  { part: 'design', label: 'Design', icon: PenTool, href: '/app/design/link/', whole: true },
  { part: 'projects', label: 'Project', icon: FolderOpen, href: '/project' },
  { part: 'board', label: 'The board', icon: Landmark, href: '/headquarters' },
];
/** The page's own build hands a policy over as text, a test as the read thing. */
const TERMINALS = ((typeof terminalPolicy === 'string' ? parse(terminalPolicy) : terminalPolicy) as { page_origin: string }).page_origin;
/** The same tab on a phone, where a new one hides the way back; a new tab on a computer. */
export const terminalLink = (compact: boolean, host: string) => ({ href: terminalAddress(TERMINALS, host), ...(compact ? {} : { target: '_blank', rel: 'noreferrer' }) });
const BUTTON = 'flex min-h-11 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium';

export function OutsideShell({ parts, compact, children }: { parts: readonly string[]; compact: boolean; children: ReactNode }) {
  const t = useWords(), path = (usePathname() ?? '').replace(/\/+$/, ''), keyboard = useScreenKeyboard();
  const [open, setOpen] = useState<'terminal' | 'more' | null>(null);
  useEffect(() => {
    setDeviceConnected(true); // nobody connects a device here: the finger at the door did that
    return onAuthRequiredEvent(() => { void lookAtDoor(); });
  }, []);
  const places = PLACES.filter((place) => parts.includes(place.part));
  // A link inside a chat may lead to a page that is shut here (Settings, the bots). It says so, instead of an empty page.
  const shut = (event: MouseEvent): void => {
    const link = (event.target as Element).closest?.('a[href]');
    if (!link || opensOutside(link.getAttribute('href') ?? '', places.map((place) => place.href))) return;
    event.preventDefault(); event.stopPropagation(); toast(t('This page opens only at the headquarters computer.'));
  };
  const look = (here: boolean): string => cn('relative flex flex-col items-center justify-center gap-0.5 text-[11px] leading-4', compact ? 'min-w-0 flex-1' : 'h-14 w-full rounded-lg',
    here ? 'font-semibold text-primary' : 'text-muted-foreground hover:text-foreground', !compact && (here ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent'));
  const face = (Icon: LucideIcon, name: string): ReactNode => <><Icon aria-hidden="true" strokeWidth={1.75} className="h-5 w-5" /><span className="max-w-full truncate">{name}</span></>;
  const rows = <>
    {places.map((place) => {
      const here = path === place.href || path.startsWith(`${place.href}/`), name = t(place.label);
      return place.whole ? <a key={place.part} href={place.href} className={look(false)}>{face(place.icon, name)}</a>
        : <Link key={place.part} href={place.href as never} aria-current={here ? 'page' : undefined} className={look(here)}>{face(place.icon, name)}</Link>;
    })}
    <button type="button" data-el="outside.terminal" aria-haspopup="dialog" className={look(false)} onClick={() => setOpen('terminal')}>{face(SquareTerminal, t('Terminal'))}</button>
  </>;
  const more = <button type="button" data-el="outside.more" aria-haspopup="dialog" className={look(false)} onClick={() => setOpen('more')}>{compact ? face(MoreHorizontal, t('More')) : face(Landmark, t('Headquarters'))}</button>;
  const leave = (): void => { void fetch('/door/leave', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null).then(() => window.location.replace('/')); };
  const sheet = compact ? 'top-auto bottom-0 left-0 max-w-full translate-x-0 translate-y-0 rounded-b-none pb-[calc(1rem+env(safe-area-inset-bottom))]' : 'max-w-sm';
  return (
    <OutsideLock><div data-elanous-outside="" className="flex h-dvh min-h-0 w-full flex-1 flex-col bg-background text-foreground" style={keyboard === null ? undefined : { height: keyboard }}>
      <div className="flex min-h-0 flex-1">
        {!compact && <nav aria-label={t('Menu')} className="flex w-[72px] shrink-0 flex-col gap-1 border-r border-sidebar-border bg-sidebar px-1.5 py-2">{rows}<span className="flex-1" />{more}</nav>}
        <main className="min-w-0 flex-1 overflow-auto" onClickCapture={shut}>{children}</main>
      </div>
      {compact && keyboard === null && <nav aria-label={t('Bottom tabs')} className="flex h-[calc(3.5rem+env(safe-area-inset-bottom))] shrink-0 items-stretch border-t border-border bg-background pb-[env(safe-area-inset-bottom)]">{rows}{more}</nav>}
      <Dialog open={open !== null} onOpenChange={(now) => { if (!now) setOpen(null); }}>
        <DialogContent className={sheet}>
          {open === 'terminal' ? <>
            <DialogTitle>{t('Terminal')}</DialogTitle>
            <DialogDescription>{t('Terminals have an address of their own, so your finger is asked once more.')}</DialogDescription>
            <a data-el="outside.terminal.open" {...terminalLink(compact, window.location.hostname)} {...(compact ? {} : { onClick: () => setOpen(null) })} className={cn(BUTTON, 'bg-primary text-primary-foreground')}>
              <SquareTerminal aria-hidden="true" className="h-4 w-4" />{t('Go to my terminals')}</a>
          </> : open === 'more' ? <>
            <DialogTitle>{t('Working place')}: {t('Headquarters')}</DialogTitle>
            <DialogDescription>{t('You are outside. Only what was opened for outside is here.')}</DialogDescription>
            <button type="button" data-el="outside.leave" onClick={leave} className={cn(BUTTON, 'border border-border')}><LogOut aria-hidden="true" className="h-4 w-4" />{t('Leave on this device')}</button>
          </> : null}
        </DialogContent>
      </Dialog>
    </div></OutsideLock>
  );
}
