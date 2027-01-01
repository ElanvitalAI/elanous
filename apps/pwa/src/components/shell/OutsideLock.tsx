'use client';

// HQ-OUTSIDE-SCREENS — around every app page behind the outside door. Locked, or ended, nothing of the headquarters is in the document any more: not
// covered, taken out. It stays in the memory of this page and comes back after the finger of the same device (lib/outside-lock.ts).
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Fingerprint, LogIn } from 'lucide-react';
import { lookAtDoor, openOutside, outsideLock, watchPerson } from '@/lib/outside-lock';
import { useWords } from '@/lib/screen-words';

const BUTTON = 'flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground';
const STAYS: ReadonlySet<string> = new Set(['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'NEXT-ROUTE-ANNOUNCER']);

/** Windows over the page (a menu, a question, an opened document) hang on the body itself, beside the page. They are taken out with it and put back. While
 *  they are out their owner may still close one: it asks the body to remove it, and the body no longer has it. */
function besideThePage(stays: (one: Element) => boolean): { readonly out: () => void; readonly back: () => void } {
  const body = document.body; let taken: Element[] = [];
  const watch = new MutationObserver(() => out());
  function out(): void {
    for (const one of [...body.children]) if (!STAYS.has(one.tagName) && !stays(one)) { one.remove(); taken.push(one); }
    if (Object.hasOwn(body, 'removeChild')) return;
    body.removeChild = <T extends Node>(one: T): T => {
      if (one.parentNode === body) return Node.prototype.removeChild.call(body, one) as T;
      taken = taken.filter((other) => other !== (one as Node)); return one;
    };
    watch.observe(body, { childList: true });
  }
  return { out, back: () => { watch.disconnect(); delete (body as { removeChild?: unknown }).removeChild; body.append(...taken); taken = []; } };
}

export function OutsideLock({ children }: { children: ReactNode }) {
  const t = useWords(), missing = useSyncExternalStore(outsideLock.subscribe, outsideLock.get, () => null);
  const [host] = useState(() => { const box = document.createElement('div'); box.style.display = 'contents'; return box; });
  // The card hangs on the body as well: an open window had put everything else out of reach.
  const [card] = useState(() => document.createElement('div'));
  const slot = useRef<HTMLDivElement | null>(null), scrolled = useRef<[Element, number, number][]>([]);
  const [beside] = useState(() => besideThePage((one) => one === card || one.contains(slot.current)));
  const [note, setNote] = useState<string | null>(null), [busy, setBusy] = useState(false);

  const away = useCallback((): void => {
    if (!host.isConnected) return;
    scrolled.current = [...host.querySelectorAll('*')].filter((one) => one.scrollTop || one.scrollLeft).map((one) => [one, one.scrollTop, one.scrollLeft]);
    host.remove(); beside.out();
  }, [host, beside]);
  const back = useCallback((): void => {
    if (outsideLock.get() || host.isConnected) return;
    slot.current?.append(host); beside.back();
    for (const [one, top, left] of scrolled.current) { one.scrollTop = top; one.scrollLeft = left; }
  }, [host, beside]);
  // At once, before React draws: the store tells us in the same step.
  useLayoutEffect(() => {
    const now = (): void => { if (outsideLock.get()) { away(); document.body.append(card); } else { card.remove(); back(); } };
    now(); const off = outsideLock.subscribe(now);
    return () => { off(); card.remove(); beside.back(); };
  }, [away, back, beside, card]);
  useEffect(() => { void lookAtDoor(); return watchPerson(away, back); }, [away, back]);
  // Without a sign-in nothing is kept, not even in memory.
  useEffect(() => { if (missing === 'sign-in') { try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* nothing kept */ } } else if (!missing) setNote(null); }, [missing]);

  const open = (): void => {
    setBusy(true); setNote(null);
    void openOutside().catch(() => setNote('Your finger could not be checked. Please press once more.')).finally(() => setBusy(false));
  };
  return <>
    <div ref={(at) => { slot.current = at; if (at && !outsideLock.get() && !host.isConnected) at.append(host); }} className="contents" />
    {missing !== 'sign-in' && createPortal(children, host)}
    {missing && createPortal(<div role="alertdialog" aria-modal="true" aria-labelledby="outside-locked" data-elanous-locked="" className="fixed inset-0 z-50 flex items-center justify-center bg-background p-4 text-foreground">
      <div className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-popover p-4">
        <p id="outside-locked" className="text-sm break-keep">{t(missing === 'finger' ? 'Not used for a while, so it was locked. What you were writing is still here when you open it with your finger.' : 'This sign-in has ended. Please come in again.')}</p>
        {note && <p role="status" className="text-sm text-muted-foreground break-keep">{t(note)}</p>}
        {missing === 'finger' ? <button type="button" data-el="outside.finger" autoFocus disabled={busy} onClick={open} className={BUTTON}><Fingerprint aria-hidden="true" className="h-4 w-4" />{t('Open with your finger')}</button>
          : <a href="/" data-el="outside.sign-in" autoFocus className={BUTTON}><LogIn aria-hidden="true" className="h-4 w-4" />{t('Come in again')}</a>}
      </div>
    </div>, card)}
  </>;
}
