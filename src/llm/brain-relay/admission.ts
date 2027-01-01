// HQ-ACP-RELAY — admission: who gets a relayed brain turn now (pure over an injected clock · one instance per relay process).
//
//   per backend   at most `max_sessions` turns at once (the spot share of that subscription — HQ's own seats run in their own
//                 processes and never pass through here, so a full relay never takes a slot from eln OP)
//   per capsule   at most `per_capsule_max` at once (one capsule cannot hold every slot) · its other conversation waits here for that seat and gets the
//                 next turn (RELAY-SECOND-TALK-GETS-NEXT-TURN: asking again every few seconds it lost to the first one each time)
//   payer         a payer whose mix.yaml pace factor is 0 (at its cap) is refused — the capsule falls back instead of burning the
//                 window HQ itself needs
//   cooldown      a backend that answered 429 / quota is refused for `cooldown_sec`
//   queue         FIFO per backend, bounded by `queue_wait_sec` → «saturated» (the capsule falls back · never an unbounded wait)
import { relayPayerFactor } from './policy.js';
import type { RelayBackend, RelayPolicy } from './policy.js';

export type AdmitRefusal = 'unknown-backend' | 'disabled' | 'account-banned' | 'payer-at-cap' | 'near-full' | 'cooling-down' | 'saturated' | 'capsule-busy' | 'aborted';
export type AdmitResult = { ok: true; /** `toOwn` = to the capsule's other conversation that waits behind this one: the seat stays with the body */ release: (o?: { toOwn?: boolean }) => void; waitedMs: number; queuedAt: number | null } | { ok: false; refusal: AdmitRefusal; detail: string; /** it waited here and the seat went to another body: it asks again later, not at once */ gaveWay?: true };

export interface PeerOccupancy {
  backend: Record<string, number>;
  payer: Record<string, number>;
  capsule?: Record<string, number>;
  groups?: Record<string, Record<string, number>>;
}

export interface AdmissionDeps {
  now?: () => number;
  /** `begun` = the turn already runs (a ban exception then keeps it to its end) */
  claudeBan?: (now: number, cacheMs: number, backend?: RelayBackend, begun?: boolean) => string | null;
  /** the exception the relay's own login has from its ban, for status */
  claudeException?: (now: number, cacheMs: number) => string | null;
  reportQuota?: (payer: string, until: number) => void;
  /** mix.yaml pace factor of a payer now (0 = at cap) · null = unknown (never blocks) */
  payerFactor?: (payer: string) => number | null;
  /** used percent of a payer's current window · null = unknown (near-full never blocks) */
  payerUsagePercent?: (payer: string) => number | null;
  /** the sole near-full line, loaded from brain-door.yaml */
  nearFullPercent?: () => number | null;
  /** occupancy of other live relay generations during overlap */
  peerOccupancy?: () => PeerOccupancy;
}

/** A body that is told «full» asks again after `full_retry_sec`, and more slowly the longer it waits: up to this many times that (client.ts). */
const RETRY_SPREAD = 6;
interface Waiter { capsule: string; hostGroup?: string | null; behindOwn?: boolean; deferStart?: boolean; resolve: (r: AdmitResult) => void; at: number; returning?: boolean; timer: ReturnType<typeof setTimeout>; onAbort?: () => void; signal?: AbortSignal }

export class RelayAdmission {
  private readonly running = new Map<string, number>();
  private readonly runningByGroup = new Map<string, Map<string, number>>();
  private readonly perCapsule = new Map<string, number>();
  private readonly queues = new Map<string, Waiter[]>();
  private readonly coolUntil = new Map<string, number>();
  private readonly payerUntil = new Map<string, number>();
  private readonly now: () => number;

  constructor(private policy: RelayPolicy, private readonly deps: AdmissionDeps = {}) { this.now = deps.now ?? Date.now; }

  setPolicy(p: RelayPolicy): void {
    this.policy = p;
    for (const backend of this.queues.keys()) this.pump(backend);
  }

  private readonly refused = new Map<string, number>();
  private readonly active = new Set<string>();
  /** A capsule that began on a payer may continue there after the near-full line. */
  private readonly startedPayers = new Map<string, Set<string>>();

  /** backend → capsule → when it was last told «full»: it is still asking, though it does not wait here */
  private readonly turnedAway = new Map<string, Map<string, number>>();

  private saturated(backend: string, detail: string, capsule: string): AdmitResult {
    const told = this.turnedAway.get(backend) ?? new Map<string, number>();
    this.turnedAway.set(backend, told.set(capsule, this.now()));
    this.refused.set(backend, (this.refused.get(backend) ?? 0) + 1);
    return { ok: false, refusal: 'saturated', detail };
  }

  private peerRunning(backend: string): number {
    return this.deps.peerOccupancy?.().backend[backend] ?? 0;
  }

  private peerCapsule(capsule: string): number {
    return this.deps.peerOccupancy?.().capsule?.[capsule] ?? 0;
  }

  private totalRunning(backend: string): number {
    return (this.running.get(backend) ?? 0) + this.peerRunning(backend);
  }

  private totalCapsule(capsule: string): number {
    return (this.perCapsule.get(capsule) ?? 0) + this.peerCapsule(capsule);
  }

  occupancy(): { backend: Record<string, number>; payer: Record<string, number>; capsule: Record<string, number>; groups: Record<string, Record<string, number>> } {
    const backend: Record<string, number> = {};
    const payer: Record<string, number> = {};
    const capsule: Record<string, number> = {};
    for (const [id, n] of this.running) {
      if (n <= 0) continue;
      backend[id] = n;
      const p = this.policy.backends[id]?.payer;
      if (p) payer[p] = (payer[p] ?? 0) + n;
    }
    for (const [c, n] of this.perCapsule) {
      if (n > 0) capsule[c] = n;
    }
    const groups: Record<string, Record<string, number>> = {};
    for (const [id, counts] of this.runningByGroup) groups[id] = Object.fromEntries(counts);
    return { backend, payer, capsule, groups };
  }

  /** This process has a turn or a body that waits for one (`snapshot` also counts the other generations). */
  busyHere(): boolean {
    return [...this.running.values()].some(n => n > 0) || [...this.queues.values()].some(q => q.length > 0);
  }

  /** Seats another generation gave back are not told to this process: it looks again. */
  pumpAll(): void {
    for (const backend of this.queues.keys()) this.pump(backend);
  }

  capacitySample() {
    return this.snapshot().map(({ backend, running, max, coolingDownSec }) => {
      const payer = this.policy.backends[backend]!.payer;
      return { backend, payer, inUse: running, max, coolingDownSec, active: this.active.has(backend),
        refusedSaturated: this.refused.get(backend) ?? 0, paceFactor: relayPayerFactor(payer, this.deps.payerFactor) };
    });
  }

  resetSample(): void {
    this.refused.clear();
    this.active.clear();
    for (const [id, count] of this.running) if (count) this.active.add(id);
  }

  /** A completed provider notice exhausts the configured pool, including queued aliases. */
  exhaust(backend: string, resetAt: string): void {
    const payer = this.policy.backends[backend]?.payer;
    const until = Date.parse(resetAt);
    if (!payer || !Number.isFinite(until)) return;
    this.payerUntil.set(payer, Math.max(this.payerUntil.get(payer) ?? 0, until));
    for (const b of Object.values(this.policy.backends)) {
      if (b.payer === payer) this.refuseQueue(b.id, 'Provider quota exhausted');
    }
    this.deps.reportQuota?.(payer, until);
  }

  private cooldownEnd(backend: string, payer: string): number {
    return Math.max(this.coolUntil.get(backend) ?? 0, this.payerUntil.get(payer) ?? 0);
  }

  /** A backend answered 429 / quota: refuse it for `cooldown_sec` (queued waiters are told now — they fall back, not wait). */
  coolDown(backend: string, why: string, until = this.now() + this.policy.cooldownSec * 1000): void {
    const payer = this.policy.backends[backend]?.payer;
    if (payer?.includes(':')) this.exhaust(backend, new Date(until).toISOString());
    this.coolUntil.set(backend, Math.max(this.coolUntil.get(backend) ?? 0, until));
    this.refuseQueue(backend, why);
  }

  private refuseQueue(backend: string, why: string): void {
    const q = this.queues.get(backend) ?? [];
    this.queues.set(backend, []);
    for (const w of q) this.settle(w, { ok: false, refusal: 'cooling-down', detail: why });
  }

  private accountBan(backend: RelayBackend, begun = false) {
    return backend.payer.split(':')[0] === 'claude' ? this.deps.claudeBan?.(this.now(), this.policy.accountBanCacheMs, backend, begun) : null;
  }

  snapshot(): { accountBan?: string | null; accountException?: string; backend: string; running: number; max: number; queued: number; behindOwn: number; coolingDownSec: number }[] {
    return Object.values(this.policy.backends).map(b => ({
      accountBan: this.accountBan(b),
      ...this.exceptionOf(b),
      backend: b.id, running: this.totalRunning(b.id), max: b.maxSessions,
      queued: this.queues.get(b.id)?.length ?? 0,
      // of those, the ones that wait for their own capsule's seat: they take no other
      behindOwn: (this.queues.get(b.id) ?? []).filter(w => this.atShare(w.capsule)).length,
      coolingDownSec: Math.max(0, Math.ceil((this.cooldownEnd(b.id, b.payer) - this.now()) / 1000)),
    }));
  }

  private exceptionOf(b: RelayBackend): { accountException?: string } {
    const line = b.payer.split(':')[0] === 'claude' ? this.deps.claudeException?.(this.now(), this.policy.accountBanCacheMs) : null;
    return line ? { accountException: line } : {};
  }

  private atShare(capsule: string): boolean { return this.totalCapsule(capsule) >= this.policy.perCapsuleMax; }

  /** Another conversation of this capsule waits for the seat it holds on `backend`, and may have it while the holder's tool runs. Not when every seat is
   *  taken and another body asks: two conversations passing one seat between them would never let it go. */
  mayHandOver(backend: string, capsule: string): boolean {
    const q = this.queues.get(backend) ?? [];
    return this.atShare(capsule) && q.some(w => w.capsule === capsule) && !(this.full(backend) && (this.othersTurnedAway(backend, capsule) || q.some(w => !this.atShare(w.capsule))));
  }

  private full(backend: string): boolean { return this.totalRunning(backend) >= (this.policy.backends[backend]?.maxSessions ?? 0); }

  private othersTurnedAway(backend: string, capsule: string): boolean {
    const since = this.now() - this.policy.fullRetrySec * 1000 * RETRY_SPREAD;
    return [...this.turnedAway.get(backend) ?? []].some(([c, at]) => c !== capsule && at >= since);
  }

  private effectiveGroup(b: RelayBackend, hostGroup?: string | null): string | null {
    if (hostGroup === undefined || !b.maxSessionsByHostGroup || !Object.keys(b.maxSessionsByHostGroup).length) return null;
    if (hostGroup && b.maxSessionsByHostGroup[hostGroup] !== undefined) return hostGroup;
    if (hostGroup === 'fixed') return null;
    return b.maxSessionsByHostGroup.spot !== undefined ? 'spot' : Object.keys(b.maxSessionsByHostGroup).reduce((a, c) => b.maxSessionsByHostGroup![a]! <= b.maxSessionsByHostGroup![c]! ? a : c);
  }
  private hasGroupRoom(b: RelayBackend, hostGroup?: string | null): boolean {
    const group = this.effectiveGroup(b, hostGroup);
    return !group || ((this.runningByGroup.get(b.id)?.get(group) ?? 0) + (this.deps.peerOccupancy?.().groups?.[b.id]?.[group] ?? 0)) < b.maxSessionsByHostGroup![group]!;
  }

  /** Ask for one slot. Resolves when granted or refused (never rejects). `behindOwn` = waits for its own capsule's seat, not for a full backend. `returning` = a conversation that lent its seat: ahead of every new one, in the
   *  order they came back. */
  admit(backend: string, capsule: string, signal?: AbortSignal, o: { queue?: boolean; returning?: boolean; behindOwn?: boolean; deferStart?: boolean; hostGroup?: string | null } = {}): Promise<AdmitResult> {
    const b = this.policy.backends[backend];
    if (!b) return Promise.resolve({ ok: false, refusal: 'unknown-backend', detail: `«${backend}» is not an hq_relay backend` });
    if (signal?.aborted) return Promise.resolve({ ok: false, refusal: 'aborted', detail: 'the capsule went away before admission' });
    const gate = this.gate(backend, capsule, o.returning);
    if (gate) return Promise.resolve(gate);
    const own = (): AdmitResult => ({ ok: false, refusal: 'capsule-busy', detail: `capsule ${capsule} already holds ${this.policy.perCapsuleMax} relayed turn(s)` });
    const behindOwn = this.atShare(capsule) && (o.behindOwn === true || o.returning === true);
    if (this.atShare(capsule) && !behindOwn) return Promise.resolve(own());
    const q = this.queues.get(backend) ?? [];
    // one that waits behind its own capsule holds no one else back from a free seat
    if (!behindOwn && q.every(w => this.atShare(w.capsule) || !this.hasGroupRoom(b, w.hostGroup)) && this.totalRunning(backend) < b.maxSessions && this.hasGroupRoom(b, o.hostGroup)) return Promise.resolve(this.grant(backend, capsule, null, o.deferStart, this.effectiveGroup(b, o.hostGroup)));
    // One that comes back to its own turn waits as long as that turn is kept for it: asking again would let a new one in between.
    const waitSec = o.returning ? this.policy.toolResultWaitSec : this.policy.queueWaitSec;
    if (waitSec <= 0 || o.queue === false && !behindOwn) return Promise.resolve(behindOwn ? own() : this.saturated(backend, `${backend} ${b.maxSessions}/${b.maxSessions} busy · no queue`, capsule));
    return new Promise<AdmitResult>((resolve) => {
      const at = this.now();
      const w: Waiter = { capsule, hostGroup: o.hostGroup, behindOwn, deferStart: o.deferStart, resolve, at, returning: o.returning, timer: setTimeout(() => {   // why: a full backend is told to the body after its wait, not left hanging
        this.drop(backend, w);
        this.settle(w, this.atShare(capsule) ? own() : this.saturated(backend, `${backend} stayed full for ${waitSec} s (queue)`, capsule));
      }, waitSec * 1000) };
      (w.timer as { unref?: () => void }).unref?.();
      if (signal) {
        w.signal = signal;
        w.onAbort = () => { this.drop(backend, w); this.settle(w, { ok: false, refusal: 'aborted', detail: 'the capsule went away while queued' }); };
        if (signal.aborted) { w.onAbort(); return; }
        signal.addEventListener('abort', w.onAbort, { once: true });
      }
      const firstNew = w.returning ? q.findIndex(x => !x.returning) : -1;
      if (firstNew < 0) q.push(w); else q.splice(firstNew, 0, w);
      this.queues.set(backend, q);
      // a free slot behind a skipped waiter (its capsule holds a turn elsewhere) goes to this one now, not after a timeout
      this.pump(backend);
    });
  }

  /** The backend-wide conditions, checked at ask time AND again when a queued waiter is about to be granted (the policy, the
   *  cooldown or the payer's pace may have changed while it waited). null = may run. */
  /** The backend-wide conditions now (off · cooling · payer at cap) without taking a slot — a parked session resuming on the slot
   *  it holds is re-checked with this. null = may run. */
  check(backend: string, capsule?: string): { ok: false; refusal: AdmitRefusal; detail: string } | null { return this.gate(backend, capsule, true); }

  private gate(backend: string, capsule?: string, begun = false): { ok: false; refusal: AdmitRefusal; detail: string } | null {
    const b = this.policy.backends[backend];
    if (!b) return { ok: false, refusal: 'unknown-backend', detail: `«${backend}» is not an hq_relay backend` };
    if (!this.policy.enabled || !b.enabled) return { ok: false, refusal: 'disabled', detail: `hq_relay backend ${backend} is off` };
    const detail = this.accountBan(b, begun);
    if (detail) return { ok: false, refusal: 'account-banned', detail };
    const cool = this.cooldownEnd(backend, b.payer);
    if (cool > this.now()) return { ok: false, refusal: 'cooling-down', detail: `${backend} answered a limit · ${Math.ceil((cool - this.now()) / 1000)} s left` };
    const factor = relayPayerFactor(b.payer, this.deps.payerFactor);
    if (factor === 0) return { ok: false, refusal: 'payer-at-cap', detail: `payer ${b.payer} is at its cap (mix.yaml pace factor 0)` };
    // Usage and policy are observations, not admission failures: a broken ledger/read leaves the value unknown.
    let used: number | null = null;
    let nearFull: number | null = null;
    try { used = this.deps.payerUsagePercent?.(b.payer) ?? null; } catch { used = null; }
    try { nearFull = this.deps.nearFullPercent?.() ?? null; } catch { nearFull = null; }
    const nearFullBlocksNewCapsule = Boolean(capsule && used !== null && nearFull !== null && Number.isFinite(used) && Number.isFinite(nearFull)
      && used >= nearFull && !this.startedPayers.get(capsule)?.has(b.payer));
    if (nearFullBlocksNewCapsule) {
      return { ok: false, refusal: 'near-full', detail: `payer ${b.payer} is ${used}% used, at or above brain-door near_full.percent ${nearFull}% for a new capsule` };
    }
    return null;
  }

  /** Record the payer only after the relay has selected a usable route and account. */
  confirmStarted(backend: string, capsule: string): void {
    const payer = this.policy.backends[backend]?.payer;
    if (payer) {
      const started = this.startedPayers.get(capsule) ?? new Set<string>();
      started.add(payer);
      this.startedPayers.set(capsule, started);
    }
  }

  private grant(backend: string, capsule: string, queuedAt: number | null, deferStart = false, hostGroup: string | null = null): AdmitResult {
    this.active.add(backend);
    if (!deferStart) this.confirmStarted(backend, capsule);
    this.turnedAway.get(backend)?.delete(capsule);
    this.running.set(backend, (this.running.get(backend) ?? 0) + 1);
    this.perCapsule.set(capsule, (this.perCapsule.get(capsule) ?? 0) + 1);
    if (hostGroup) {
      let byGroup = this.runningByGroup.get(backend);
      if (!byGroup) { byGroup = new Map(); this.runningByGroup.set(backend, byGroup); }
      byGroup.set(hostGroup, (byGroup.get(hostGroup) ?? 0) + 1);
    }
    let released = false;
    return {
      ok: true, queuedAt, waitedMs: queuedAt === null ? 0 : this.now() - queuedAt,
      release: (o) => {
        if (released) return;
        released = true;
        const wasFull = this.full(backend);
        this.running.set(backend, Math.max(0, (this.running.get(backend) ?? 1) - 1));
        const left = Math.max(0, (this.perCapsule.get(capsule) ?? 1) - 1);
        if (left) this.perCapsule.set(capsule, left); else this.perCapsule.delete(capsule);
        if (hostGroup) {
          const groups = this.runningByGroup.get(backend);
          const left = (groups?.get(hostGroup) ?? 1) - 1;
          if (left > 0) groups!.set(hostGroup, left); else groups?.delete(hostGroup);
        }
        const q = this.queues.get(backend) ?? [], next = o?.toOwn ? q.findIndex(w => w.capsule === capsule) : -1;
        if (next < 0) this.afterOwnTurn(backend, capsule, wasFull);
        else q.unshift(...q.splice(next, 1));
        // every queue: a waiter skipped elsewhere because this capsule held its share may run now
        this.pump(backend);
        for (const other of this.queues.keys()) if (other !== backend) this.pump(other);
      },
    };
  }

  /** A body's turn ended. Its other conversation has the body's one place in the row, not a second one: behind everyone who waits here. When every
   *  seat was taken and another body was just told so, it asks again like that body does, or its two conversations would pass one seat between them. */
  private afterOwnTurn(backend: string, capsule: string, wasFull: boolean): void {
    const q = this.queues.get(backend) ?? [], own = q.filter(w => w.capsule === capsule && !w.returning);
    if (!own.length) return;
    this.queues.set(backend, [...q.filter(w => !own.includes(w)), ...own]);
    if (!wasFull || !this.othersTurnedAway(backend, capsule)) return;
    for (const w of own.filter(x => x.behindOwn)) { this.drop(backend, w); this.settle(w, { ...this.saturated(backend, `${backend} is full and another body waits for a seat`, capsule), gaveWay: true } as AdmitResult); }
  }

  private pump(backend: string): void {
    const b = this.policy.backends[backend];
    let q = this.queues.get(backend) ?? [];
    const gate = q.length ? this.gate(backend) : null;
    if (gate) {
      // the backend went off / cooled / its payer reached the cap while these waited — they fall back now; a turn that had begun
      // is asked as one (a ban exception keeps it)
      const kept = this.gate(backend, undefined, true) ? [] : q.filter(w => w.returning);
      const gone = q.filter(w => !kept.includes(w));
      this.queues.set(backend, q = kept);
      for (const w of gone) this.settle(w, gate);
    }
    while (b && q.length && this.totalRunning(backend) < b.maxSessions) {
      // FIFO, skipping a waiter whose capsule already holds its share (it keeps its place)
      const i = q.findIndex(w => !this.atShare(w.capsule) && this.hasGroupRoom(b, w.hostGroup));
      if (i < 0) break;
      const [w] = q.splice(i, 1);
      const waitingGate = this.gate(backend, w!.capsule, w!.returning);
      if (waitingGate) { this.settle(w!, waitingGate); continue; }
      this.settle(w!, this.grant(backend, w!.capsule, w!.at, w!.deferStart, this.effectiveGroup(b, w!.hostGroup)));
    }
  }

  private drop(backend: string, w: Waiter): void {
    const q = this.queues.get(backend) ?? [];
    const i = q.indexOf(w);
    if (i >= 0) q.splice(i, 1);
  }

  private settle(w: Waiter, r: AdmitResult): void {
    clearTimeout(w.timer);
    if (w.onAbort) w.signal?.removeEventListener('abort', w.onAbort);
    w.resolve(r);
  }
}
