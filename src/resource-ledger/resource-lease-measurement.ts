import { RESOURCE_LANES, type ResourceLane, type ResourceLease } from './resource-lease-types.js';

export interface ResourceMeasurement {
  host: string;
  observedAt: string;
  pods: Array<{ id: string; fp?: string; lane?: string; mission?: string; nodeName?: string; host?: string; scopeUnknown?: boolean; managed?: boolean; phase: string; cpu?: number; memoryBytes?: number; memoryUnknown?: boolean }>;
  processes: Array<{ id: string; fp?: string; lane?: string; mission?: string; command: string }>;
  errors: string[];
}

export interface ResourceFinding {
  kind: 'stale' | 'reaped-candidate' | 'orphan' | 'drift' | 'measurement-unavailable';
  host: string;
  id: string;
  fp?: string;
  detail: string;
  action: 'report-only';
  leaseHeartbeatAt?: string;
  leaseExpiresAtMs?: number;
  observedAtMs?: number;
  resourcePresent?: boolean;
}

export interface ResourceMatrixRow {
  host: string;
  lane: ResourceLane;
  capacity: number | null;
  leases: number;
  leasedCpu: number;
  leasedMemoryBytes: number;
  observedPodCpuRequests: number | null;
  observedPodMemoryRequestsBytes: number | null;
  deltaCpuRequests: number | null;
  deltaMemoryRequestsBytes: number | null;
  measuredPods: number | null;
  unknownPods: number | null;
  measuredProcesses: number | null;
  unknownProcesses: number | null;
  deltaLeasesVsPods: number | null;
}

export function reconcileResourceLeases(input: { leases: readonly ResourceLease[]; measurements: readonly ResourceMeasurement[]; now?: Date }): ResourceFinding[] {
  const now = (input.now ?? new Date()).getTime();
  const findings: ResourceFinding[] = [];
  const measurements = new Map(input.measurements.map(row => [row.host, row]));
  const known = new Map(input.leases.map(lease => [lease.fp, lease]));
  for (const lease of input.leases) {
    const measured = measurements.get(lease.host);
    const lastBeat = Date.parse(lease.heartbeatAt);
    const stale = !Number.isFinite(lastBeat) || now - lastBeat > lease.ttlMs;
    if (stale) findings.push({ kind: 'stale', host: lease.host, id: lease.id, fp: lease.fp,
      leaseHeartbeatAt: lease.heartbeatAt, leaseExpiresAtMs: Number.isFinite(lastBeat) ? lastBeat + lease.ttlMs : undefined,
      observedAtMs: now,
      detail: `heartbeat age ${Number.isFinite(lastBeat) ? Math.max(0, now - lastBeat) : 'unknown'}ms exceeds ttl ${lease.ttlMs}ms`, action: 'report-only' });
    if (!measured) continue;
    const observed = [...measured.pods, ...measured.processes].filter(item => item.fp === lease.fp);
    if (stale && measured.errors.length === 0 && observed.length === 0) findings.push({ kind: 'reaped-candidate', host: lease.host, id: lease.id, fp: lease.fp,
      leaseHeartbeatAt: lease.heartbeatAt, leaseExpiresAtMs: Number.isFinite(lastBeat) ? lastBeat + lease.ttlMs : undefined,
      observedAtMs: now, resourcePresent: false,
      detail: 'expired lease absent from measured Pod/process inventory; no deletion performed', action: 'report-only' });
    for (const item of observed) {
      const pod = !item.id.startsWith('pid:');
      const expectedMission = lease.mission.cell ?? lease.mission.goalId;
      const laneDrift = (pod || item.lane !== undefined) && item.lane !== lease.lane;
      const missionDrift = expectedMission !== undefined && (pod || item.mission !== undefined) && item.mission !== expectedMission;
      if (!('scopeUnknown' in item && item.scopeUnknown) && (!('host' in item) || item.host !== 'unknown')
        && (lease.host !== measured.host || laneDrift || missionDrift)) {
        findings.push({ kind: 'drift', host: lease.host, id: item.id, fp: lease.fp,
          detail: `lease=${lease.host}/${lease.lane}/${expectedMission ?? 'unknown'} observed=${measured.host}/${item.lane ?? 'unknown'}/${item.mission ?? 'unknown'}`, action: 'report-only' });
      }
    }
  }
  const measuredHosts = new Set(input.measurements.map(row => row.host));
  for (const host of new Set(input.leases.filter(lease => !measuredHosts.has(lease.host)).map(lease => lease.host))) findings.push({
    kind: 'measurement-unavailable', host, id: host, detail: 'host measurement unavailable', action: 'report-only' });
  for (const measurement of input.measurements) {
    if (measurement.errors.length) findings.push({ kind: 'measurement-unavailable', host: measurement.host, id: measurement.host,
      detail: measurement.errors.join('; '), action: 'report-only' });
    for (const item of [...measurement.pods.filter(pod => pod.managed), ...measurement.processes.filter(process => process.fp)]) {
      const owner = item.fp ? known.get(item.fp) : undefined;
      if (owner && owner.host !== measurement.host) findings.push({ kind: 'drift', host: measurement.host, id: item.id, fp: owner.fp,
        detail: `lease host=${owner.host} observed host=${measurement.host}`, action: 'report-only' });
      else if (!item.fp || !owner) findings.push({ kind: 'orphan', host: measurement.host, id: item.id,
        ...(item.fp ? { fp: item.fp } : {}), detail: item.fp ? 'observed fingerprint has no active lease' : 'observed Pod/process has no fingerprint', action: 'report-only' });
    }
  }
  return findings;
}

export function resourceMatrix(input: { hosts: readonly { host: string; capacity?: Partial<Record<ResourceLane, number>> }[]; leases: readonly ResourceLease[]; measurements: readonly ResourceMeasurement[] }): ResourceMatrixRow[] {
  const measured = new Map(input.measurements.map(row => [row.host, row]));
  return input.hosts.flatMap(({ host, capacity }) => RESOURCE_LANES.map(lane => {
    const leases = input.leases.filter(lease => lease.host === host && lease.lane === lane);
    const measurement = measured.get(host);
    const pods = measurement && !measurement.errors.length ? measurement.pods.filter(pod => pod.managed && pod.host !== 'unknown' && pod.lane === lane) : null;
    const podCpu = pods ? pods.reduce((sum, pod) => sum + (pod.cpu ?? 0), 0) : null;
    const podMemory = pods ? pods.reduce((sum, pod) => sum + (pod.memoryBytes ?? 0), 0) : null;
    const leasedCpu = leases.reduce((sum, lease) => sum + (lease.resources.cpu ?? 0), 0);
    const leasedMemoryBytes = leases.reduce((sum, lease) => sum + (lease.resources.memoryBytes ?? 0), 0);
    return { host, lane, capacity: capacity?.[lane] ?? null, leases: leases.length,
      leasedCpu, leasedMemoryBytes,
      observedPodCpuRequests: podCpu, observedPodMemoryRequestsBytes: podMemory,
      deltaCpuRequests: podCpu === null ? null : leasedCpu - podCpu,
      deltaMemoryRequestsBytes: podMemory === null ? null : leasedMemoryBytes - podMemory,
      measuredPods: pods?.length ?? null,
      unknownPods: measurement ? measurement.pods.filter(pod => pod.scopeUnknown || pod.host === 'unknown').length : null,
      measuredProcesses: measurement && !measurement.errors.length
        ? measurement.processes.filter(process => process.fp && leases.some(lease => lease.fp === process.fp)).length : null,
      unknownProcesses: measurement && !measurement.errors.some(error => error.startsWith('ps:'))
        ? measurement.processes.filter(process => !process.fp).length : null,
      deltaLeasesVsPods: pods ? leases.length - pods.length : null };
  }));
}
