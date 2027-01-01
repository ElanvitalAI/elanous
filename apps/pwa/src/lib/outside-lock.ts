'use client';
// HQ-OUTSIDE-SCREENS — when a page behind the outside door must be empty. The door decides; the page asks it, and locks by itself when nobody has pressed
// or typed for as long as the door waits, also without a line.
import { parse } from 'yaml';
import doorPolicy from '../../../../graphs/policies/hq-door.yaml';
import { clearAuthRequired } from './auth-required';
import { type DoorAsk, fetchDoorAsk, giveDoorFinger } from './hq-outside-finger';

/** Which step is missing. Null: open. */
export type Missing = 'finger' | 'sign-in' | null;
let missing: Missing = null, opened = 0, ask: DoorAsk | null = null;
const heard = new Set<() => void>();
export const outsideLock = { get: (): Missing => missing, /** How often this page was opened again: who listens begins anew. */ opened: (): number => opened, subscribe: (tell: () => void): (() => void) => { heard.add(tell); return () => { heard.delete(tell); }; } };
const say = (now: Missing): void => { if (missing === now) return; missing = now; for (const tell of [...heard]) tell(); };

/** The page's own build hands a policy over as text, a test as the read thing. */
export const IDLE_MS = ((typeof doorPolicy === 'string' ? parse(doorPolicy) : doorPolicy) as { idle_ms: number }).idle_ms;
export const LOOK_MS = 15_000; // not-policy: how soon a page notices that its session was ended at the headquarters
const TELL_MS = 60_000; // not-policy: a person who works is told to the door once a minute, far below its limit of tries

export function lockOutside(step: Exclude<Missing, null>): void {
  if (missing === 'sign-in' || missing === step) return;
  say(step);
  // A phone allows the finger only right after a press, so the question is fetched before.
  if (step === 'finger') { ask = fetchDoorAsk(); ask.question.catch(() => undefined); }
}
/** The page locks first and the door follows, so that loading the page again does not open it. Without a line the page stays locked and says it again. */
let untold = false;
const lockHere = (): void => { lockOutside('finger'); untold = true; tellLocked(); };
const tellLocked = (): void => { void fetch('/door/lock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', keepalive: true }).then((answer) => { if (answer.ok || answer.status === 401) untold = false; }, () => undefined); };
/** Asks the door. No answer changes nothing: on a broken line the pause still counts here. */
export async function lookAtDoor(send: typeof fetch = fetch): Promise<void> {
  const said = await send('/door/state', { cache: 'no-store' }).then((answer) => answer.json() as Promise<{ step?: string }>).catch(() => null);
  if (said?.step === 'finger') lockOutside('finger');
  else if (said?.step === 'sign-in' || said?.step === 'no-device') lockOutside('sign-in');
}
/** The finger on the same page. Only the device that had opened it gets back what stood here; any other begins anew. */
export async function openOutside(anew: () => void = () => window.location.replace(window.location.pathname)): Promise<void> {
  const mine = ask; ask = null;
  let same: boolean;
  try { same = await giveDoorFinger(mine); } catch (error) {
    if (error instanceof Error && error.message === 'sign-in') lockOutside('sign-in'); else { ask = fetchDoorAsk(); ask.question.catch(() => undefined); }
    throw error;
  }
  if (!same) return anew();
  untold = false; clearAuthRequired(); opened += 1; say(null);
}

/** Watches for a person and for the end of the session. `away` takes the page's content out at once, `back` puts it back. */
export function watchPerson(away: () => void, back: () => void, now: () => number = Date.now): () => void {
  let person = now(), told = 0, shared = 0;
  const late = (): boolean => now() - person >= IDLE_MS;
  const here = (): void => {
    if (missing) return;
    if (late()) { lockHere(); return; } // the press that wakes the computer is not one on this page
    person = now(); if (person - shared >= LOOK_MS) { shared = person; others?.postMessage('here'); }
    if (person - told < TELL_MS) return;
    told = person;
    void fetch('/door/here', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((answer) => { if (answer.status === 401) void lookAtDoor(); }, () => { told = 0; });
  };
  const look = (): void => { if (missing) { if (untold) tellLocked(); return; } if (late()) lockHere(); else if (document.visibilityState === 'visible') void lookAtDoor(); };
  const shown = (event: PageTransitionEvent): void => {
    if (!event.persisted) return;
    person = missing ? person : Math.min(person, now());
    if (late()) lockHere();
    void lookAtDoor().then(() => { if (!missing) back(); });
  };
  // Another tab of this browser has the same sign-in: who works there is here too, and this tab must not lock that one.
  const others = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('elanous-hq-door');
  if (others) others.onmessage = () => { if (!missing) person = now(); };
  const unlocked = outsideLock.subscribe(() => { if (!missing) { person = now(); told = 0; } });
  const signs = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
  for (const sign of signs) window.addEventListener(sign, here, { capture: true, passive: true });
  document.addEventListener('visibilitychange', look); window.addEventListener('focus', look);
  window.addEventListener('pagehide', away); window.addEventListener('pageshow', shown);
  const timer = setInterval(look, LOOK_MS); // wait-reason: an empty chair and a session ended at the headquarters tell nobody
  return () => {
    unlocked(); clearInterval(timer); others?.close();
    for (const sign of signs) window.removeEventListener(sign, here, { capture: true });
    document.removeEventListener('visibilitychange', look); window.removeEventListener('focus', look);
    window.removeEventListener('pagehide', away); window.removeEventListener('pageshow', shown);
  };
}
export function resetOutsideLockForTests(): void { missing = null; opened = 0; untold = false; ask = null; heard.clear(); }
