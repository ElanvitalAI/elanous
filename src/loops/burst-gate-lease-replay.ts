// Replay only: no production ledger, host discovery, cloud client or actuator.
import { planScale, type ScaleInput } from './op-pulse-burst.js';

export interface ReplayHost { id: string; ramGiB: number; cpu: number; }
export interface ReplayLease { id: string; host: string; slots: number; expiresAt: number; }
export interface ReplayRequest { ramGiB: number; cpu: number; count: number; ttlMin: number; reason: string; requester: string; }
export type ReplayResult =
  | { outcome: 'no-increase'; slots: number }
  | { outcome: 'refused'; slots: number; request: ReplayRequest }
  | { outcome: 'granted'; slots: number; request: ReplayRequest; lease: ReplayLease };

/** A synthetic RES world, deliberately incapable of contacting real resources. */
export class GateLeaseReplay {
  private leases: ReplayLease[] = [];
  private sequence = 0;
  constructor(private readonly hosts: readonly ReplayHost[]) {
    if (new Set(hosts.map(h => h.id)).size !== hosts.length || hosts.some(h => !h.id || !Number.isFinite(h.ramGiB) || h.ramGiB <= 0 || !Number.isFinite(h.cpu) || h.cpu <= 0)) throw new Error('invalid replay hosts');
  }
  tick(input: ScaleInput, size: { ramGiBPerSlot: number; cpuPerSlot: number; ttlMin: number }): ReplayResult {
    const now = input.now.getTime();
    if (!Number.isFinite(now) || !Number.isFinite(size.ramGiBPerSlot) || size.ramGiBPerSlot <= 0 || !Number.isFinite(size.cpuPerSlot) || size.cpuPerSlot <= 0 || !Number.isFinite(size.ttlMin) || size.ttlMin <= 0 || !Number.isFinite(now + size.ttlMin * 60_000)) throw new Error('invalid replay size or time');
    this.leases = this.leases.filter(l => l.expiresAt > now);
    const active = this.leases.reduce((n, l) => n + l.slots, 0);
    const base = input.levels.pregate ?? 0;
    const current = base + active;
    const decision = planScale({ ...input, levels: { ...input.levels, pregate: current } }).find(d => d.lane === 'pregate' && !d.blocked && d.to > d.from);
    if (!decision) return { outcome: 'no-increase', slots: current };
    const count = decision.to - decision.from;
    const request: ReplayRequest = { ramGiB: size.ramGiBPerSlot * count, cpu: size.cpuPerSlot * count, count: 1, ttlMin: size.ttlMin, reason: 'burst pregate slots', requester: 'OP' };
    const host = this.hosts.find(h => h.ramGiB >= request.ramGiB && h.cpu >= request.cpu && !this.leases.some(l => l.host === h.id));
    if (!host) return { outcome: 'refused', slots: current, request };
    const lease: ReplayLease = { id: `replay-${++this.sequence}`, host: host.id, slots: count, expiresAt: now + size.ttlMin * 60_000 };
    this.leases.push(lease);
    return { outcome: 'granted', slots: current + count, request, lease: { ...lease } };
  }
  release(id: string): boolean {
    const before = this.leases.length;
    this.leases = this.leases.filter(l => l.id !== id);
    return this.leases.length !== before;
  }
}
