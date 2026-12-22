import type { WorkerRegistrySnapshot } from '../nexus/worker-registry/types';

/** Port for CAPSULE-ISOLATION-LADDER / CAPSULE-HARVEST-OUTCOME-ROW.
 * Totals must cover the same observation window; absent telemetry is never zero. */
export interface FleetTelemetry {
  capsules?: Readonly<Record<string, { level?: 'L0' | 'L1' | 'L2a' | 'L2b' | 'L3'; verb?: string }>>;
  window?: { hours: number; jobs: number; subagentJobs: number; landings: number;
    usableOutputs: number; memoryGbHours: number | null; diskGbHours: number | null };
}
export interface FleetViewModel {
  view: 'view@1'; kind: 'fleet'; at: string; maxFreshnessMs: number;
  capsules: Array<{ id: string; level: string | null; body: string; host: string | null;
    verb: string | null; elapsedMs: number | null; hostState: 'online' | 'offline' | 'unknown' }>;
  kpis: { memoryOutput: number | null; diskOutput: number | null; share: number | null; landings: number | null };
}
const ratio = (n: number | undefined, d: number | null | undefined): number | null =>
  n != null && d != null && Number.isFinite(n) && Number.isFinite(d) && n >= 0 && d > 0 ? n / d : null;

/** Read-only projection of the existing registry. No placement, new ledger, or inference of isolation from body. */
export function fleetView(snapshot: WorkerRegistrySnapshot, telemetry: FleetTelemetry = {}): FleetViewModel {
  const hosts = new Map(snapshot.hosts.map(h => [h.name, h.alive]));
  const capsules: FleetViewModel['capsules'] = [];
  for (const worker of snapshot.workers) {
    if (worker.actualState === 'done' || worker.actualState === 'failed') continue;
    let driver: unknown;
    try { driver = JSON.parse(worker.capabilitiesJson ?? '{}')?.fleet?.driver; } catch { continue; }
    if (typeof driver !== 'string' || !driver) continue;
    const elapsed = Date.parse(snapshot.at) - Date.parse(worker.createdAt);
    const detail = telemetry.capsules?.[worker.id];
    capsules.push({ id: worker.id, level: detail?.level ?? null, body: driver, host: worker.host,
      verb: detail?.verb ?? null, elapsedMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : null,
      hostState: worker.host && hosts.has(worker.host) ? hosts.get(worker.host) ? 'online' : 'offline' : 'unknown' });
  }
  const w = telemetry.window;
  return { view: 'view@1', kind: 'fleet', at: snapshot.at, maxFreshnessMs: snapshot.maxFreshnessMs, capsules,
    kpis: { memoryOutput: ratio(w?.usableOutputs, w?.memoryGbHours), diskOutput: ratio(w?.usableOutputs, w?.diskGbHours),
      share: w && w.subagentJobs <= w.jobs ? ratio(w.subagentJobs, w.jobs) : null, landings: ratio(w?.landings, w?.hours) } };
}
