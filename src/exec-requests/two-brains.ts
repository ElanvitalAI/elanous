// Somebody stands in front of a screen and one brain is silent: after a short while the same question goes to a second one, of another company.
// Whoever speaks first is heard, the other is stopped. A brain that breaks off gives its place to the one that has not been asked yet.
export interface Brain { ask(soFar: (whole: string) => void, signal: AbortSignal): Promise<string> }
export const SECOND_AFTER_MS = 6_000; // not-policy: a brief answer begins within 5 s when all is well; two of the same company stall together. source: 48 calls measured on 12-31
export const SILENT_AFTER_MS = 25_000; // not-policy: nobody hears of a missing answer before this, and nobody waits longer for a first word

export function firstToSpeak(first: Brain, second: () => Brain | undefined, silent: () => Promise<Error>, soFar?: (whole: string) => void, wait = { second: SECOND_AFTER_MS, silent: SILENT_AFTER_MS }, /** The time of the whole wish is over. */ stopped?: AbortSignal): Promise<string> {
  if (stopped?.aborted) return Promise.reject(stopped.reason);
  return new Promise((done, fail) => {
    const stops: AbortController[] = []; let speaker: number | undefined, over = false, left = 0, asked = false, why: unknown;
    const end = (how: () => void): void => { if (over) return; over = true; stopped?.removeEventListener('abort', halt); clearTimeout(other); clearTimeout(last); for (const stop of stops) stop.abort(); how(); };
    const speaks = (n: number): boolean => { if (over || (speaker !== undefined && speaker !== n)) return false; if (speaker === undefined) { speaker = n; clearTimeout(other); clearTimeout(last); stops.forEach((stop, i) => { if (i !== n) stop.abort(); }); if (!n) asked = false; /* stopped before it spoke: should the first one break off, it may be asked anew */ } return true; };
    const start = (brain: Brain): void => {
      const n = stops.length, stop = new AbortController(); stops.push(stop); left += 1;
      void Promise.resolve().then(() => brain.ask((whole) => { if (whole && speaks(n)) soFar?.(whole); }, stop.signal)).then(
        (text) => { left -= 1; if (text.trim() ? speaks(n) : speaker === n) end(() => done(text)); else if (speaker === undefined) gone(new Error('an empty answer')); },
        (error: unknown) => { left -= 1; if (over || (speaker !== undefined && speaker !== n)) return; if (speaker === n) { speaker = undefined; soFar?.(''); last = quiet(); } /* what it had begun leaves the screen: the other one starts anew */ gone(error); });
    };
    const ask = (): void => { if (asked || over) return; asked = true; clearTimeout(other); const brain = second(); if (brain) start(brain); };
    const gone = (error: unknown): void => { why ??= error; ask(); if (!left) end(() => fail(why)); };
    const quiet = () => setTimeout(() => { void silent().then((error) => { if (speaker === undefined) end(() => fail(error)); }); }, wait.silent); // wait-reason: a guest is told after this, not kept
    let last = quiet(); const other = setTimeout(ask, wait.second); // wait-reason: the first brain gets its time before a second one is asked
    const halt = (): void => end(() => fail(stopped!.reason)); stopped?.addEventListener('abort', halt);
    start(first);
  });
}
