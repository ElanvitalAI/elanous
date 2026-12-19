/** HOST-CLAIM-DOOR: ask the guardian's host door until granted, the deadline, or the stop signal. */
export async function waitHostClaim(untilMs: number, signal: AbortSignal | undefined, everyMs: number,
  claim: (kind: string) => ReturnType<typeof import('../kit/resource-facts/host-claims.js').claimHostSlot> = (k) => (require('../kit/resource-facts/host-claims.js') as typeof import('../kit/resource-facts/host-claims.js')).claimHostSlot(k),
  now: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise<void>((res) => setTimeout(res, ms))): Promise<ReturnType<typeof import('../kit/resource-facts/host-claims.js').claimHostSlot>> {
  let last = 'no host slot asked yet';
  for (;;) {
    if (signal?.aborted) return { granted: false, why: 'batch stopped while waiting for a host slot' };
    if (now() > untilMs) return { granted: false, why: `host slot wait over — ${last}` };
    const c = claim('decompose-sub');
    // a claim granted after the stop or past the deadline is given back at once — such a batch never starts a sub-cell
    if (c.granted && (signal?.aborted || now() > untilMs)) { c.release(); return { granted: false, why: signal?.aborted ? 'batch stopped while waiting for a host slot' : 'host slot granted past the wait — given back' }; }
    if (c.granted) return c;
    last = c.why;
    await sleep(everyMs);
  }
}
