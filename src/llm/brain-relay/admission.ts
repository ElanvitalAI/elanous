// HQ-ACP-RELAY — admission: who gets a relayed brain turn now (pure over an injected clock · one instance per relay process).
//
//   per backend   at most `max_sessions` turns at once (the spot share of that subscription — HQ's own seats run in their own
//                 processes and never pass through here, so a full relay never takes a slot from eln OP)
//   per capsule   at most `per_capsule_max` at once (one capsule cannot hold every slot)
//   payer         a payer whose mix.yaml pace factor is 0 (at its cap) is refused — the capsule falls back instead of burning the
//                 window HQ itself needs
//   cooldown      a backend that answered 429 / quota is refused for `cooldown_sec`
//   queue         FIFO per backend, bounded by `queue_wait_sec` → «saturated» (the capsule falls back · never an unbounded wait)
import { relayPayerFactor } from './policy.js';
import type { RelayPolicy } from './policy.js';

export type AdmitRefusal = 'unknown-backend' | 'disabled' | 'payer-at-cap' | 'cooling-down' | 'saturated' | 'capsule-busy' | 'aborted';
export type AdmitResult = { ok: true; release: () => void; waitedMs: number; queuedAt: number | null } | { ok: false; refusal: AdmitRefusal; detail: string };

export interface AdmissionDeps {
  now?: () => number;
  reportQuota?: (payer: string, until: number) => void;
  /** mix.yaml pace factor of a payer now (0 = at cap) · null = unknown (never blocks) */
  payerFactor?: (payer: string) => number | null;
}

interface Waiter { capsule: string; resolve: (r: AdmitResult) => void; at: number; timer: ReturnType<typeof setTimeout>; onAbort?: () => void; signal?: AbortSignal }

export class RelayAdmission {
  private readonly running = new Map<string, number>();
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

  private saturated(backend: string, detail: string): AdmitResult {
    this.refused.set(backend, (this.refused.get(backend) ?? 0) + 1);
    return { ok: false, refusal: 'saturated', detail };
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

  snapshot(): { backend: string; running: number; max: number; queued: number; coolingDownSec: number }[] {
    return Object.values(this.policy.backends).map(b => ({
      backend: b.id, running: this.running.get(b.id) ?? 0, max: b.maxSessions, queued: this.queues.get(b.id)?.length ?? 0,
      coolingDownSec: Math.max(0, Math.ceil((this.cooldownEnd(b.id, b.payer) - this.now()) / 1000)),
    }));
  }

  /** Ask for one slot. Resolves when granted or refused (never rejects). */
  admit(backend: string, capsule: string, signal?: AbortSignal, o: { queue?: boolean } = {}): Promise<AdmitResult> {
    const b = this.policy.backends[backend];
    if (!b) return Promise.resolve({ ok: false, refusal: 'unknown-backend', detail: `«${backend}» is not an hq_relay backend` });
    if (signal?.aborted) return Promise.resolve({ ok: false, refusal: 'aborted', detail: 'the capsule went away before admission' });
    const gate = this.gate(backend);
    if (gate) return Promise.resolve(gate);
    if ((this.perCapsule.get(capsule) ?? 0) >= this.policy.perCapsuleMax)
      return Promise.resolve({ ok: false, refusal: 'capsule-busy', detail: `capsule ${capsule} already holds ${this.policy.perCapsuleMax} relayed turn(s)` });
    const q = this.queues.get(backend) ?? [];
    if (q.length === 0 && (this.running.get(backend) ?? 0) < b.maxSessions) return Promise.resolve(this.grant(backend, capsule, null));
    if (this.policy.queueWaitSec <= 0 || o.queue === false) return Promise.resolve(this.saturated(backend, `${backend} ${b.maxSessions}/${b.maxSessions} busy · no queue`));
    return new Promise<AdmitResult>((resolve) => {
      const at = this.now();
      const w: Waiter = { capsule, resolve, at, timer: setTimeout(() => {
        this.drop(backend, w);
        this.settle(w, this.saturated(backend, `${backend} stayed full for ${this.policy.queueWaitSec} s (queue)`));
      }, this.policy.queueWaitSec * 1000) };
      (w.timer as { unref?: () => void }).unref?.();
      if (signal) {
        w.signal = signal;
        w.onAbort = () => { this.drop(backend, w); this.settle(w, { ok: false, refusal: 'aborted', detail: 'the capsule went away while queued' }); };
        if (signal.aborted) { w.onAbort(); return; }
        signal.addEventListener('abort', w.onAbort, { once: true });
      }
      q.push(w);
      this.queues.set(backend, q);
      // a free slot behind a skipped waiter (its capsule holds a turn elsewhere) goes to this one now, not after a timeout
      this.pump(backend);
    });
  }

  /** The backend-wide conditions, checked at ask time AND again when a queued waiter is about to be granted (the policy, the
   *  cooldown or the payer's pace may have changed while it waited). null = may run. */
  /** The backend-wide conditions now (off · cooling · payer at cap) without taking a slot — a parked session resuming on the slot
   *  it holds is re-checked with this. null = may run. */
  check(backend: string): { ok: false; refusal: AdmitRefusal; detail: string } | null { return this.gate(backend); }

  private gate(backend: string): { ok: false; refusal: AdmitRefusal; detail: string } | null {
    const b = this.policy.backends[backend];
    if (!b) return { ok: false, refusal: 'unknown-backend', detail: `«${backend}» is not an hq_relay backend` };
    if (!this.policy.enabled || !b.enabled) return { ok: false, refusal: 'disabled', detail: `hq_relay backend ${backend} is off` };
    const cool = this.cooldownEnd(backend, b.payer);
    if (cool > this.now()) return { ok: false, refusal: 'cooling-down', detail: `${backend} answered a limit · ${Math.ceil((cool - this.now()) / 1000)} s left` };
    const factor = relayPayerFactor(b.payer, this.deps.payerFactor);
    if (factor === 0) return { ok: false, refusal: 'payer-at-cap', detail: `payer ${b.payer} is at its cap (mix.yaml pace factor 0)` };
    return null;
  }

  private grant(backend: string, capsule: string, queuedAt: number | null): AdmitResult {
    this.active.add(backend);
    this.running.set(backend, (this.running.get(backend) ?? 0) + 1);
    this.perCapsule.set(capsule, (this.perCapsule.get(capsule) ?? 0) + 1);
    let released = false;
    return {
      ok: true, queuedAt, waitedMs: queuedAt === null ? 0 : this.now() - queuedAt,
      release: () => {
        if (released) return;
        released = true;
        this.running.set(backend, Math.max(0, (this.running.get(backend) ?? 1) - 1));
        const left = Math.max(0, (this.perCapsule.get(capsule) ?? 1) - 1);
        if (left) this.perCapsule.set(capsule, left); else this.perCapsule.delete(capsule);
        // every queue: a waiter skipped elsewhere because this capsule held its share may run now
        this.pump(backend);
        for (const other of this.queues.keys()) if (other !== backend) this.pump(other);
      },
    };
  }

  private pump(backend: string): void {
    const b = this.policy.backends[backend];
    const q = this.queues.get(backend) ?? [];
    const gate = q.length ? this.gate(backend) : null;
    if (gate) {
      // the backend went off / cooled / its payer reached the cap while these waited — they fall back now
      this.queues.set(backend, []);
      for (const w of q) this.settle(w, gate);
      return;
    }
    while (b && q.length && (this.running.get(backend) ?? 0) < b.maxSessions) {
      // FIFO, skipping a waiter whose capsule already holds its share (it keeps its place)
      const i = q.findIndex(w => (this.perCapsule.get(w.capsule) ?? 0) < this.policy.perCapsuleMax);
      if (i < 0) break;
      const [w] = q.splice(i, 1);
      this.settle(w!, this.grant(backend, w!.capsule, w!.at));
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
