/** Deadlines and observed durations for one board attempt. Legacy launchers retain a claim-time lease. */
export class WaitAndWork {
  readonly attemptAt: number;
  until: number;
  waiting = false;
  startedAt: number | undefined;
  constructor(private readonly now: () => number, private readonly end: number, private readonly leaseMs: number) {
    this.attemptAt = now();
    this.until = Math.min(end, this.attemptAt + leaseMs);
  }
  wait(): boolean {
    if (this.waiting || this.startedAt !== undefined) return true;
    if (this.now() >= this.until) return false;
    this.waiting = true;
    this.until = this.end;
    return true;
  }
  start(): boolean {
    if (this.startedAt !== undefined) return true;
    const now = this.now();
    if (now >= this.until) return false;
    this.startedAt = now;
    this.until = Math.min(this.end, now + this.leaseMs);
    return true;
  }
  durations(): { waited: number; worked: number } | undefined {
    const finished = Math.min(this.now(), this.until);
    if (this.startedAt !== undefined) return { waited: Math.max(0, this.startedAt - this.attemptAt), worked: Math.max(0, finished - this.startedAt) };
    if (this.waiting) return { waited: Math.max(0, finished - this.attemptAt), worked: 0 };
    return undefined;
  }
}
