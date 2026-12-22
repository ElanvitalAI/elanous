import { createLiveSubagentOverflow } from '../../../worker/subagent-overflow.js';
import { densityKpi, densityPolicy, type DensitySample } from '../../../worker/subagent-density.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic 16 GiB spot with measured 3 GiB / 1 core tasks. Policy reserves 1 GiB: five fit.
export function densityFixture() {
  let now = Date.parse('2026-12-22T00:00:00Z');
  const sample: DensitySample = { at: now, windowStart: now - 3_600_000,
    tasks: [{ taskId: 'measured-task', rssMb: 3072, cpuCores: 1 }], runningTaskIds: [], usableOutputs: 4, ramGbHours: 2 };
  const host: HostFact = { host: 'synthetic-spot', roles: ['burst'], paid: true, paidApproved: true, hq: false,
    health: 'healthy', priority: 1, ncpu: 8, load1: 0, memAvailGb: 16, factsAt: new Date(now).toISOString(),
    note: null, source: 'ledger', preemptible: true, guardian: { capacity: { subagentDensityManaged: true, subagentDensity: sample } } };
  let current = host;
  const finish: Array<() => void> = [], pending: Promise<unknown>[] = [], events: unknown[] = [];
  const abort = new AbortController();
  const port = createLiveSubagentOverflow({ timeoutMs: 10_000, now: () => now, densityHosts: () => [current],
    hostNames: async () => [host.host], log: (event, data) => events.push({ event, ...data }),
    captureUniverse: async () => ({ patch: null, stamp: { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40),
      patchHash: null, patchBytes: 0, configDirId: 'synthetic', stateRootName: 'synthetic-density' } }),
    ssh: async () => new Promise(resolve => {
      finish.push(() => resolve({ code: 0, stdout: 'usable result', stderr: '' }));
    }),
  });
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  return { port, sample, events, finish, flush,
    launch: async (id: string) => {
      await import('../../../worker/child-harness-continue.js');
      pending.push(port.runRemote({ taskId: id, description: id, prompt: id, subagentType: 'general-purpose', depth: 0,
        argv: ['true'] }, host.host, 'child-harness', abort.signal).catch(e => e));
      await flush();
    },
    host: (patch: Partial<HostFact>) => { current = { ...current, ...patch }; },
    advance: (ms: number) => { now += ms; },
    kpi: () => densityKpi([current], now),
    async close() { abort.abort(); finish.forEach(done => done()); await Promise.all(pending); },
  };
}

export async function densityScene(kind: 'capacity' | 'spike' | 'stale' | 'lost') {
  const f = densityFixture();
  try {
    if (kind === 'capacity') {
      await Promise.all(Array.from({ length: 6 }, (_, i) => f.launch(`task-${i}`)));
      const full = f.port.densitySnapshot();
      f.finish[0]?.(); await f.flush();
      const drained = f.port.densitySnapshot();
      return { ok: full.running === 5 && full.queued === 1 && drained.running === 5 && drained.queued === 0,
        evidence: { full, drained } };
    }
    if (kind === 'spike') {
      await f.launch('running');
      f.host({ memAvailGb: 0.5 });
      await f.launch('waiting');
      const blocked = f.port.densitySnapshot();
      f.host({ memAvailGb: 16 });
      await f.port.hosts(); await f.flush();
      const recovered = f.port.densitySnapshot();
      return { ok: blocked.running === 1 && blocked.queued === 1 && recovered.running === 2 && recovered.queued === 0,
        evidence: { blocked, recovered } };
    }
    if (kind === 'stale') f.advance(densityPolicy().maxAgeMs + 1);
    else f.host({ health: 'unhealthy' });
    await f.launch('must-wait');
    const s = f.port.densitySnapshot();
    return { ok: s.running === 0 && s.queued === 1, evidence: s };
  } finally { await f.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-SUBAGENT-DENSITY-GOVERNOR-PROOF', 'capacity'],
  ['SUBAGENT-DENSITY-MEMORY-SPIKE', 'spike'],
  ['SUBAGENT-DENSITY-STALE-SAMPLE', 'stale'],
  ['SUBAGENT-DENSITY-HOST-LOSS', 'lost'],
].map(([id, kind]) => ({ id: id!, title: `Measured subagent density: ${kind}`, async run(ctx) {
  const r = await densityScene(kind as Parameters<typeof densityScene>[0]);
  ctx.recorder.event('subagent.density', r.evidence);
  return r.ok ? { ok: true } : { ok: false, reason: 'Density admission violated', diff: JSON.stringify(r.evidence) };
} }));
