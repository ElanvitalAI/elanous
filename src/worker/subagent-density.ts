// SUBAGENT-DENSITY-GOVERNOR: guardian measurement interface, not a body-size estimate.
import doc from '../../graphs/policies/subagent-density.yaml';
import type { HostFact } from '../kit/resource-facts/types.js';

export interface DensitySample {
  at: number;
  /** Retained measured task costs; these are observations, never policy estimates. */
  tasks: readonly { taskId: string; rssMb: number; cpuCores: number }[];
  runningTaskIds: readonly string[];
  /** Same measured window; usable means accepted output, not merely exit zero. */
  windowStart: number;
  usableOutputs: number;
  ramGbHours: number;
}
export interface DensityView {
  sample: DensitySample | null;
  availableRamMb: number;
  availableCpu: number;
  reason: string;
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bounded = (v: unknown, lo: number, hi: number): number => finite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
export function densityPolicy() {
  return { maxAgeMs: bounded(doc.max_age_ms, 1, 300_000),
    reserveRamMb: bounded(doc.reserve_ram_mb, 0, 1_048_576),
    reserveCpu: bounded(doc.reserve_cpu, 0, 1024),
    pollMs: bounded(doc.poll_ms, 10, 60_000), maxQueueMs: bounded(doc.max_queue_ms, 1, 3_600_000) };
}

export function densityManaged(host: HostFact | undefined): boolean {
  const c = host?.guardian?.capacity as Record<string, unknown> | undefined;
  return !!c && (c.subagentDensityManaged === true || Object.hasOwn(c, 'subagentDensity'));
}

/** Guardian-owned world metadata: capacity.subagentDensity. No process RSS/count attribution. */
export function densityView(host: HostFact | undefined, now: number): DensityView {
  const closed = (reason: string): DensityView => ({ sample: null, availableRamMb: 0, availableCpu: 0, reason });
  if (!host || host.health !== 'healthy' || host.state === 'retired' || host.state === 'removed') return closed('host unavailable');
  const raw = (host.guardian?.capacity as { subagentDensity?: unknown } | undefined)?.subagentDensity;
  if (!raw || typeof raw !== 'object') return closed('subagent measurements missing');
  const s = raw as DensitySample;
  const p = densityPolicy();
  const fresh = (at: number) => finite(at) && at <= now && now - at <= p.maxAgeMs;
  if (Date.parse(host.factsAt ?? '') !== s.at) return closed('incoherent host and subagent measurements');
  if (!fresh(s.at) || !fresh(Date.parse(host.factsAt ?? ''))) return closed('subagent or host measurements stale');
  if (!Array.isArray(s.runningTaskIds) || s.runningTaskIds.some(id => typeof id !== 'string' || !id)
    || new Set(s.runningTaskIds).size !== s.runningTaskIds.length) return closed('invalid running task ids');
  if (!Array.isArray(s.tasks) || !s.tasks.length || s.tasks.some(t => !t || typeof t.taskId !== 'string' || !t.taskId
    || !finite(t.rssMb) || t.rssMb <= 0 || !finite(t.cpuCores) || t.cpuCores < 0)
    || new Set(s.tasks.map(t => t.taskId)).size !== s.tasks.length) return closed('invalid subagent measurements');
  if (!finite(host.memAvailGb) || host.memAvailGb < 0 || !finite(host.ncpu) || host.ncpu <= 0
    || !finite(host.load1) || host.load1 < 0) return closed('host headroom unmeasured');
  return { sample: s, availableRamMb: Math.max(0, host.memAvailGb * 1024 - p.reserveRamMb),
    availableCpu: Math.max(0, host.ncpu - host.load1 - p.reserveCpu), reason: 'measured headroom' };
}

/** Host headroom already includes observed tasks. Reserve only starts not yet in the snapshot. */
export function densityRoom(view: DensityView, reservedTaskIds: readonly string[]): number {
  if (!view.sample) return 0;
  const tasks = view.sample.tasks;
  const observed = new Set(view.sample.runningTaskIds);
  const pending = new Set(reservedTaskIds.filter(id => !observed.has(id))).size;
  let ram = 0, cpu = 0;
  for (const t of tasks) { ram = Math.max(ram, t.rssMb); cpu = Math.max(cpu, t.cpuCores); }
  const cpuSlots = view.availableCpu <= 0 ? 0 : cpu === 0 ? Infinity : Math.floor(view.availableCpu / cpu);
  return Math.max(0, Math.min(Math.floor(view.availableRamMb / ram), cpuSlots) - pending);
}

export function densityKpi(hosts: readonly HostFact[], now: number) {
  const rows = hosts.map(host => {
    const view = densityView(host, now), s = view.sample;
    const measuredWindow = s && finite(s.windowStart) && s.windowStart < s.at && finite(s.usableOutputs)
      && Number.isInteger(s.usableOutputs) && s.usableOutputs >= 0 && finite(s.ramGbHours) && s.ramGbHours > 0;
    return { host: host.host, spot: host.preemptible === true, running: s?.runningTaskIds.length ?? null,
      usablePerGbHour: measuredWindow ? s.usableOutputs / s.ramGbHours : null, reason: view.reason };
  });
  return { hosts: rows, line: `subagent density: ${rows.map(r => `${r.host}${r.spot ? ' (spot)' : ''} ${r.running ?? 'unmeasured'} running · usable/GB·h ${r.usablePerGbHour ?? 'unmeasured'}`).join('; ') || 'unmeasured'}` };
}
