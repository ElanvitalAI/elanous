// Somebody stands in front of a screen and waits. After a while he hears that it takes longer; later the wish ends and says so, and what is done stays.
// Only time in which Elanous works is counted: while the host is asked, or while other guests are first, no clock runs.
export const GUEST_NOTE_MS = 40_000; // not-policy: a wish that is well is over before this; source: 11 wishes measured on 12-31
export const GUEST_END_MS = 120_000; // not-policy: nobody stands in front of a screen longer
export const GUEST_NOTE = '조금 더 걸려요. 그동안 다른 말씀도 하실 수 있어요.';
export interface GuestTime { readonly note: number; readonly end: number; /** The longest time in line (guest-turns.ts). */ readonly turn?: number }

/** Does the work and stops it at the end of its time. `signal` reaches the AI, so that nothing goes on behind the guest's back. */
export async function inGuestTime(work: (signal: AbortSignal) => Promise<void>, slow: () => void, over: () => void, time: GuestTime = { note: GUEST_NOTE_MS, end: GUEST_END_MS }): Promise<void> {
  const stop = new AbortController(); let end!: ReturnType<typeof setTimeout>;
  const note = setTimeout(slow, time.note); // wait-reason: the guest hears that it goes on
  const late = new Promise<void>((done) => { end = setTimeout(() => { try { over(); } finally { stop.abort(new Error('the time of a guest is over')); done(); } }, time.end); }); // wait-reason: the end of a wish nobody waits for any longer
  try { await Promise.race([work(stop.signal), late]); } finally { clearTimeout(note); clearTimeout(end); }
}
