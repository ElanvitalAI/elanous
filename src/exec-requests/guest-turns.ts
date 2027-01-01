// Many guests speak at once. Only so many wishes are worked on together, or all of them become slow; the others wait and read how many are before them.
// The device that was served longest ago comes next, so nobody who says ten things keeps ten others waiting. The owner never stands in this line.
const TOGETHER = 3; // not-policy: more at once on one login make every guest wait longer
export const TURN_WAIT_MS = 180_000; // not-policy: nobody stands in line longer without being told

interface Waiting { readonly device: string; readonly weight: number; readonly tell: (ahead: number) => void; readonly go: () => void }

export class GuestTurns {
  private used = 0; private running = 0; private served = 0;
  private readonly lastTurn = new Map<string, number>();
  private waiting: Waiting[] = [];

  /** Waits for a turn and does the work in it. `false`: no turn came in time, or `back` ended the waiting; nothing was done. */
  async run(device: string, weight: number, tell: (ahead: number) => void, work: () => Promise<void>, most = TURN_WAIT_MS, back?: AbortSignal): Promise<boolean> {
    let late: ReturnType<typeof setTimeout> | undefined;
    let leave: () => void = () => {};
    const mine = await new Promise<boolean>((done) => {
      if (back?.aborted) return done(false);
      const entry: Waiting = { device, weight, tell, go: () => done(true) };
      leave = () => { this.waiting = this.waiting.filter((one) => one !== entry); done(false); this.next(); };
      late = setTimeout(leave, most); // wait-reason: the longest time in line
      back?.addEventListener('abort', leave, { once: true }); // whoever goes away frees his place at once, also in front of others
      this.waiting.push(entry); this.next();
    });
    clearTimeout(late); back?.removeEventListener('abort', leave); if (!mine) return false;
    try { await work(); return true; } finally { this.used -= weight; this.running -= 1; this.next(); }
  }

  /** The line as it stands: one of each device after the other, the one served longest ago first. */
  private inOrder(): Waiting[] {
    const last = new Map(this.lastTurn), left = [...this.waiting], out: Waiting[] = []; let n = this.served;
    while (left.length) {
      let at = 0; left.forEach((one, i) => { if ((last.get(one.device) ?? 0) < (last.get(left[at]!.device) ?? 0)) at = i; });
      const [one] = left.splice(at, 1); out.push(one!); last.set(one!.device, n += 1);
    }
    return out;
  }

  private next(): void {
    const line = this.inOrder(); let begun = 0;
    for (const one of line) {
      if (this.used + one.weight > TOGETHER) break; // a heavy one is not overtaken by light ones for ever
      begun += 1; this.waiting = this.waiting.filter((other) => other !== one); this.used += one.weight; this.running += 1; this.lastTurn.set(one.device, this.served += 1); one.go();
    }
    line.slice(begun).forEach((one, i) => { one.tell(this.running + i); });
  }
}
