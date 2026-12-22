import { cardsRoot, loadCard, type AgentCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { WorkerWatchDeps, WorkerWatchDoors } from '../../../loop-agent/v3/worker-watch-kind.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type HandFacts, type RegistryFacts } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

const base: AgentBody = {
  observe: () => ({ kpi: 0, subjects: [], facts: [] }),
  plan: () => [],
  actions: {},
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPERVISE-VIA-WORKER-REGISTRY-2',
  title: 'Shared worker watch routes census incidents through the shipped policies',
  async run(ctx) {
    const start = Date.parse('2026-12-04T00:00:00Z');
    const profilePolicy = loadWorkerProfilePolicy();
    const censusPolicy = loadCensusPolicy();
    const ports = (card: AgentCard): AgentPorts => ({
      memory: fileAgentMemory(ctx.universeRoot, card.id, card.supervisor),
      post: () => null,
      beat: () => {},
    });
    const doctor = loadCard('run-doctor');
    const admin = loadCard('admin');
    const macrophage = readGraphBody('macrophage-agent').card;
    const timeline = [
      { event: 'baseline', incident: false, expected: [] },
      { event: 'stall-parent-failure-and-approval-overdue', incident: true,
        expected: ['restart:SIM-PANE', 'stop:child', 'card:approval'] },
      { event: 'heartbeat-parent-and-approval-recovered', incident: false, expected: [] },
    ];

    for (const [index, { event, incident, expected }] of timeline.entries()) {
      const now = start + index * 60_000;
      const row = (
        id: string, kind: string, actualState: string,
        { owner = null, parent = null, ageMin = 0 }: { owner?: string | null; parent?: string | null; ageMin?: number } = {},
      ): RegistryFacts => ({
        id, kind, actualState, owner, parent, host: null, capabilitiesJson: null,
        updatedAt: new Date(now).toISOString(),
        stateSince: new Date(now - ageMin * 60_000).toISOString(),
      });
      const hands = ['SIM-PANE', 'SIM-SHELL'].map((seat, index): HandFacts => ({
        seat, home: 'SIM', state: 'working', address: `sim/tab/${index}`, stalled: incident,
        heartbeatAt: now - (incident ? 20 * 60_000 : 0),
      }));
      const registry = [
        row('worker-sim-pane', 'pane-agent', 'working', { owner: 'SIM-PANE' }),
        row('worker-sim-shell', 'shell', 'working', { owner: 'SIM-SHELL' }),
        row('parent', 'cli', incident ? 'failed' : 'working'),
        row('child', 'inline-agent', 'working', { parent: 'parent' }),
        row('unknown-parent-child', 'inline-agent', 'working', { parent: 'unknown' }),
        row('approval', 'cli', incident ? 'needs-approval' : 'working', { ageMin: 5760 }),
        row('fresh-approval', 'cli', 'needs-approval'),
      ];
      ctx.recorder.event('worker-watch.census-input', { event, hands, registry });
      const census = buildWorkerCensus({ hands, discovery: null, registry, policy: profilePolicy, census: censusPolicy, now });

      const actual: string[] = [];
      const record = (door: keyof WorkerWatchDoors) => async (id: string) => {
        actual.push(`${door}:${id}`);
        ctx.recorder.event('worker-watch.door', { event, door, id });
      };
      let release!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const started = new Promise<void>(resolve => { entered = resolve; });
      const deps: WorkerWatchDeps = {
        census: async () => census,
        doors: { restart: async id => { await record('restart')(id); entered(); await gate; }, stop: record('stop'), card: record('card') },
      };
      const at = new Date(now);
      const first = supervisorTick(doctor, base, ports(doctor), at, cardsRoot(), undefined, undefined, deps);
      let concurrent;
      if (incident) {
        // A policy regression can finish the tick without ever opening the door.
        if (!await Promise.race([started.then(() => true), first.then(() => false)])) {
          return { ok: false, reason: 'run-doctor did not start the stalled worker restart', diff: JSON.stringify((await first).report) };
        }
        try {
          concurrent = (await supervisorTick(doctor, base, ports(doctor), at, cardsRoot(), undefined, undefined, deps)).report;
        } finally { release(); }
      } else { release(); }
      const doctorReport = (await first).report;
      if (incident) {
        ctx.recorder.event('worker-watch.concurrent', { actual: [...actual], failed: concurrent!.failed, deferred: concurrent!.deferred });
        // 29ae13e6d0: a held restart lease defers the duplicate; it is not an action failure.
        if (JSON.stringify(actual) !== JSON.stringify(['restart:SIM-PANE']) || concurrent!.failed.length !== 0
          || concurrent!.acted.length !== 0 || concurrent!.refused.length !== 0
          || JSON.stringify(concurrent!.deferred) !== JSON.stringify(['SIM-PANE: worker restart already in progress'])) {
          return { ok: false, reason: 'concurrent restart not suppressed', diff: JSON.stringify({ actual, concurrent }) };
        }
      }
      const reports = [
        doctorReport,
        (await graphBodyTick('macrophage-agent', { stateRoot: ctx.universeRoot, now: at, ports: ports(macrophage), workerWatch: deps })).report,
        (await supervisorTick(admin, base, ports(admin), at, cardsRoot(), undefined, undefined, deps)).report,
      ];
      const counts = reports.map(({ subjects, planned }) => [subjects, planned]);
      const expectedCounts = incident ? [[1, 1], [1, 1], [1, 1]] : [[0, 0], [0, 0], [0, 0]];
      ctx.recorder.event('worker-watch.done-when', { event, actual, expected, counts });
      if (reports.some(report => report.error || report.failed.length || report.refused.length)
        || JSON.stringify(actual) !== JSON.stringify(expected)
        || JSON.stringify(counts) !== JSON.stringify(expectedCounts)) {
        return {
          ok: false,
          reason: 'worker-watch target or action mismatch',
          diff: `${event}: expected ${JSON.stringify({ expected, expectedCounts })}; got ${JSON.stringify({ actual, counts, reports })}`,
        };
      }
    }
    return { ok: true };
  },
}];
