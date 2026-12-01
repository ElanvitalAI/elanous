// BATON-RETURN-NOT-TIED-TO-UPDATE-ALL (대표 12-01 10:2x): the els server's own watch over an automatic OP → acting-seat lease.
//   ① return — every probe (15 s), a live OP TUI on the desired build that registered after the hand returns the lease, whoever
//      restarted OP and whether or not the update-all that handed it is still alive (exec-in-place keeps the pid: startedAt decides).
//   ② incident — a missed registration deadline opens `els-baton-return-missed:OP` (owner = liaison map → RELEASE-ROCKET ·
//      subscriber OP) and keeps it open until the lease is gone (returned · taken · expired) — not a single mail that scrolls away.
import { BATON_RETURN_MISSED_KEY, opBackOnDesired, type BatonAlert, type BatonLease, type OpRowProbe } from './baton.js';

export const BATON_PROBE_EVERY_MS = 15_000; // not-policy: server probe cadence of the pty manifest (one sqlite read)

export interface BatonIncidentDoor {
  raise(input: { key: string; owner: string; by: string; detail: string }, now: Date): { outcome: string };
  resolve(key: string, m: { by: string; why: string }, now: Date): unknown;
}

export interface BatonWatchPorts {
  readonly rows: () => readonly OpRowProbe[];
  readonly desired: () => string | undefined;
  readonly incidents: () => BatonIncidentDoor | null;
  readonly ownerOf: (key: string) => string | null;
  /** The server's return path (memo · audit · snapshot): true = the lease went back. */
  readonly returnLease: (source: string) => boolean;
  readonly log: (line: string) => void;
}

export class BatonWatch {
  private lastProbe = Number.NEGATIVE_INFINITY;
  /** Unknown at boot (a server restart drops the in-memory lease) → the first lease-free step resolves a left-over incident. */
  private open = true;
  constructor(private readonly lease: BatonLease, private readonly ports: BatonWatchPorts, private readonly clock: () => number = Date.now,
    private readonly probeEveryMs = BATON_PROBE_EVERY_MS) {}

  /** Once per server tick, after `lease.tick()` (its alert, if any, is passed in). */
  step(alert: BatonAlert | null): void {
    const now = this.clock();
    if (alert) this.raise(alert, now);
    const auto = this.lease.autoState();
    if (!auto) { if (this.open) this.resolve('the OP acting lease is no longer held', now); return; }
    if (now - this.lastProbe < this.probeEveryMs) return;
    this.lastProbe = now;
    let back = false;
    try { back = opBackOnDesired(this.ports.rows(), this.ports.desired(), auto.since); } catch { back = false; }
    if (!back) return;
    if (this.ports.returnLease('server probe: a live OP TUI on the desired build registered after the hand')) {
      this.ports.log('auto-return by server probe (OP on desired build)');
      if (this.open) this.resolve('the new OP is live on the desired build — lease returned by the server', now);
    }
  }

  private raise(alert: BatonAlert, now: number): void {
    const owner = this.ports.ownerOf(BATON_RETURN_MISSED_KEY);
    const door = this.ports.incidents();
    if (!owner || !door) { this.ports.log(`incident ${BATON_RETURN_MISSED_KEY} not raised (${!owner ? 'no owner in liaison map' : 'incident ledger unavailable'})`); return; }
    try {
      const r = door.raise({ key: BATON_RETURN_MISSED_KEY, owner, by: 'els-baton',
        detail: `the new OP pane did not register within the deadline after ${alert.reason} (since ${alert.since}) — ${alert.acting} keeps the OP acting lease (extended to ${alert.expiresAt}) until OP is live on the desired build` }, new Date(now));
      this.open = true;
      this.ports.log(`incident ${BATON_RETURN_MISSED_KEY} ${r.outcome} · owner ${owner}`);
    } catch (error) { this.ports.log(`incident ${BATON_RETURN_MISSED_KEY} raise failed: ${error instanceof Error ? error.message : String(error)}`); }
  }

  private resolve(why: string, now: number): void {
    this.open = false;
    try { this.ports.incidents()?.resolve(BATON_RETURN_MISSED_KEY, { by: 'els-baton', why }, new Date(now)); this.ports.log(`incident ${BATON_RETURN_MISSED_KEY} resolved`); }
    catch { /* the next raise merges */ }
  }
}
