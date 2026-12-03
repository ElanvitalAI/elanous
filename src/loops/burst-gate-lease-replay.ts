// Replay only: no production ledger, host discovery, cloud client or actuator.
import { planScale, type ScaleInput, type ScaleDecision } from './op-pulse-burst.js';
import { planCapacityWithState, DEFAULT_POLICY, type CapacityRequest, type HostSpec } from '../res-graphs/capacity.js';
import type { requestLease } from '../res-graphs/burst.js';

export interface ReplayHost { id: string; ramGiB: number; cpu: number; }
export interface ReplayLease { id: string; host: string; slots: number; expiresAt: number; }
// Keep the fake's boundary checked against the actual RES size and host-lease contracts.
export type ReplayRequest = CapacityRequest;
export type ReplayHostRequest = Parameters<typeof requestLease>[1];
export type ReplayResult =
  | { outcome: 'no-increase'; slots: number }
  | { outcome: 'refused'; slots: number; request: ReplayRequest }
  | { outcome: 'granted'; slots: number; request: ReplayRequest; lease: ReplayLease };

function validateReplaySizeAndTime(now: number, size: { ramGiBPerSlot: number; cpuPerSlot: number; ttlMin: number }): void {
  if (!Number.isFinite(now) || !Number.isFinite(size.ramGiBPerSlot) || size.ramGiBPerSlot <= 0 || !Number.isFinite(size.cpuPerSlot) || size.cpuPerSlot <= 0 || !Number.isFinite(size.ttlMin) || size.ttlMin <= 0 || size.ttlMin > 1440 || !Number.isFinite(now + size.ttlMin * 60_000)) throw new Error('invalid replay size or time');
}

/** A synthetic RES world, deliberately incapable of contacting real resources. */
export class GateLeaseReplay {
  private leases: ReplayLease[] = [];
  private sequence = 0;
  private readonly waiting: string[];
  constructor(private readonly hosts: readonly ReplayHost[], waiting: readonly string[] = []) {
    if (new Set(hosts.map(h => h.id)).size !== hosts.length || hosts.some(h => !h.id || !Number.isFinite(h.ramGiB) || h.ramGiB <= 0 || !Number.isFinite(h.cpu) || h.cpu <= 0)) throw new Error('invalid replay hosts');
    this.waiting = [...waiting];
  }
  /** Synthetic work identities remain queued until explicitly dispatched. */
  waitingItems(): string[] { return [...this.waiting]; }
  dispatch(): string | undefined { return this.waiting.shift(); }
  tick(input: ScaleInput, size: { ramGiBPerSlot: number; cpuPerSlot: number; ttlMin: number }): ReplayResult {
    const base = input.levels.pregate ?? 0;
    const now = input.now.getTime();
    validateReplaySizeAndTime(now, size);
    this.leases = this.leases.filter(l => l.expiresAt > now);
    const active = this.leases.reduce((n, l) => n + l.slots, 0);
    const current = base + active;
    const decision = planScale({ ...input, levels: { ...input.levels, pregate: current } }).find(d => d.lane === 'pregate' && !d.blocked && d.to > d.from);
    return this.requestDecision(decision, current, input.now, size);
  }
  /** Accept an existing planner decision; no filesystem, network, or real RES state. */
  requestDecision(decision: ScaleDecision | undefined, current: number, time: Date, size: { ramGiBPerSlot: number; cpuPerSlot: number; ttlMin: number }): ReplayResult {
    const now = time.getTime();
    validateReplaySizeAndTime(now, size);
    this.leases = this.leases.filter(l => l.expiresAt > now);
    if (!decision || decision.lane !== 'pregate' || decision.blocked || decision.to <= decision.from) return { outcome: 'no-increase', slots: current };
    const count = decision.to - decision.from;
    const request: ReplayRequest = { ramGiB: size.ramGiBPerSlot * count, cpu: size.cpuPerSlot * count, count: 1, ttlMin: size.ttlMin, reason: 'burst pregate slots', requester: 'OP' };
    // The real RES sizing policy receives only synthetic hosts/state; it cannot read the production ledger or start anything.
    const catalog: HostSpec[] = this.hosts.filter(h => !this.leases.some(l => l.host === h.id)).map(h => ({
      host: h.id, kind: 'lan', ramGiB: h.ramGiB, cpu: h.cpu, ratePerHourUsd: 0, source: 'config',
    }));
    const selected = planCapacityWithState(request, time, catalog, DEFAULT_POLICY, [], null, () => false);
    if (selected.outcome !== 'picked') return { outcome: 'refused', slots: current, request };
    const hostRequest: ReplayHostRequest = { host: selected.picks[0]!.host, ttlMin: request.ttlMin, reason: request.reason, requester: request.requester, budgetUsd: 0, ratePerHourUsd: 0 };
    const lease: ReplayLease = { id: `replay-${++this.sequence}`, host: hostRequest.host, slots: count, expiresAt: now + size.ttlMin * 60_000 };
    this.leases.push(lease);
    return { outcome: 'granted', slots: current + count, request, lease: { ...lease } };
  }
  /** Expire synthetic leases and return the remaining leased slot count. */
  activeSlots(time: Date): number {
    const now = time.getTime();
    if (!Number.isFinite(now)) throw new Error('invalid replay time');
    this.leases = this.leases.filter(l => l.expiresAt > now);
    return this.leases.reduce((sum, lease) => sum + lease.slots, 0);
  }
  releaseAll(): void { this.leases = []; }
  releaseSlots(count: number): void {
    while (count > 0 && this.leases.length > 0) {
      const lease = this.leases[this.leases.length - 1]!;
      const n = Math.min(count, lease.slots);
      lease.slots -= n; count -= n;
      if (lease.slots === 0) this.leases.pop();
    }
  }
  release(id: string): boolean {
    const before = this.leases.length;
    this.leases = this.leases.filter(l => l.id !== id);
    return this.leases.length !== before;
  }
}
