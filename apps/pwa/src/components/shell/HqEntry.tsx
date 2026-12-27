'use client';

import { useEffect, useState } from 'react';
import { COMPANY_SIGN_IN, cameInByTicket, comeIn, leave, takeTicket, type EntryRefusal } from '@/lib/hq-entry';
import { useWords } from '@/lib/screen-words';

const WHY: Readonly<Record<EntryRefusal, string>> = {
  device: 'This device is not approved at the headquarters. Ask for it to be added to the device list.',
  'not-operator': 'This account does not run the headquarters, or the sign-in took too long. Come in again.',
  member: 'The Elanous account server does not answer. Try again in a moment.',
  busy: 'Too many tries. Wait a minute, then try again.',
  browser: 'This browser is too old for the headquarters. Update this device, then come in again.',
  'not-ready': 'The headquarters is not ready for this yet. It needs a newer Elanous or its device list.',
  unreachable: 'The headquarters does not answer. Check that Tailscale is on, then try again.',
};
const HOME = '/app/';
// 출처: the step into the headquarters takes about 1 s over a 250 ms road. When the line breaks in that second the browser may stay on this page
// for good (12-25, lap 1408); after 8 s the person gets the button. Nothing is asked again by itself: a busy headquarters may still be answering.
export const STEP_LIMIT_MS = 8_000;
/** One ticket, one question. The app around this screen can put it up twice while it starts, and the second one finds the
 *  address already empty: it must wait for the same answer, not say «out» over a sign-in that worked. */
let asked: Promise<'in' | EntryRefusal> | null = null;

/** The one screen between the company sign-in and the headquarters on a device without the app. */
export function HqEntry({ ended = false, stepLimitMs = STEP_LIMIT_MS }: { ended?: boolean; stepLimitMs?: number }) {
  const t = useWords();
  const [state, setState] = useState<'opening' | 'out' | 'in' | 'left' | EntryRefusal>(ended ? 'out' : 'opening');
  useEffect(() => {
    if (ended) return;
    let alive = true, late: ReturnType<typeof setTimeout> | undefined;
    const ticket = takeTicket(window.location, window.history);
    if (ticket) asked = comeIn(ticket);
    if (!asked) { setState(cameInByTicket() ? 'in' : 'out'); return; }
    void asked.then((answer) => {
      if (!alive) return;
      if (answer === 'in') { late = setTimeout(() => setState('in'), stepLimitMs); window.location.replace(HOME); } else setState(answer);
    });
    return () => { alive = false; clearTimeout(late); };
  }, [ended, stepLimitMs]);

  const primary = 'inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-primary px-4 text-base font-medium text-primary-foreground';
  const line = state === 'opening' ? 'Opening the headquarters…' : state === 'in' ? 'You are in the headquarters.' : state === 'left' ? 'You have left the headquarters on this device.'
    : state === 'out' ? (ended ? 'Your headquarters sign-in is over. Come in again to go on.' : 'Only the people who run the headquarters come in here.') : WHY[state];
  return (
    <main data-elanous-hq-entry={state} className="fixed inset-0 z-[100] flex items-center justify-center overflow-auto bg-background p-6 text-foreground">
      <section className="w-full max-w-sm space-y-5 text-center">
        <h1 className="text-2xl font-semibold">{t('Elanous headquarters')}</h1>
        <p role={state in WHY ? 'alert' : 'status'} className="text-base text-muted-foreground">{t(line)}</p>
        {state === 'in' ? <>
          <a href={HOME} className={primary}>{t('Go to the headquarters')}</a>
          <button type="button" className="min-h-11 text-sm underline" onClick={() => { asked = null; void leave().then(() => setState('left')); }}>{t('Leave the headquarters')}</button>
        </> : state !== 'opening' && <a href={COMPANY_SIGN_IN} className={primary}>{t('Come in with the company account')}</a>}
      </section>
    </main>
  );
}
