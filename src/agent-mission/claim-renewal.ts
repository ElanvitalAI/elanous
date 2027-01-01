/** Says to HQ again and again that this worker lives. `ask` answers false when another living worker has the claim: that is said once and
 *  the asking ends, the work does not. HQ that cannot be reached is asked again at the next time. */
export function renewClaim(ask: () => Promise<boolean>, lost: () => void, everyMs: number): { stop(): Promise<void> } {
  let asking: Promise<void> | undefined;
  const timer = setInterval(() => {
    asking ??= ask().then(held => { if (!held) { clearInterval(timer); lost(); } }, () => { /* the next time asks again */ }).finally(() => { asking = undefined; });
  }, everyMs);
  timer.unref?.(); // never keeps the process alive
  // A question still on its way is waited for: it must not take the claim again after it was given back.
  return { async stop() { clearInterval(timer); await asking; } };
}
