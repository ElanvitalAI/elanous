import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeWrite, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { stageSlotsTick, type StageSlotsSnapshot } from '../../../kit/stage-slots/index.js';
import { liveAuthorSlots, liveStageSlotsPolicy, readStageSignals, recordStageSignal, stageSignalsPath, stageSlotsSnapshotPath, writeStageSlotsSnapshot } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-SLOTS-WAIT-P50-AUTHOR',
  title: 'Publish six queue-age medians and use the author cap under sustained pressure',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const path = stageSignalsPath(stateRoot);
    const snapshotPath = stageSlotsSnapshotPath(stateRoot);
    const policy = liveStageSlotsPolicy();
    const fleet = loadFleetConductorPolicy();
    const minute = 60_000;
    const start = Date.UTC(2026, 11, 7);
    const expected = { review: 4, land: 6, release: 8, impl: 10, test: 12, author: 5 };
    const peak: number[] = [];
    let prev: StageSlotsSnapshot | null = null;

    for (const elapsed of [0, 10, 20]) {
      const now = new Date(start + elapsed * minute);
      const goals: Record<string, GoalRow> = {};
      for (let i = 0; i < 12; i++) {
        const id = `OP-SYNTHETIC-${i}`;
        goals[id] = { id, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0',
          title: 'Synthetic goal', done: 'Synthetic event observed', route: 'goal', why: 'simulation',
          status: 'routed', attempts: 0, at: new Date(now.getTime() - (i % 3 + 4) * minute).toISOString(), triedHosts: [] };
      }
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      let active = 0;
      let maxActive = 0;
      const ports: Pick<ConductorPorts, 'authorCap' | 'authorSignal' | 'brain'> = {
        authorCap: at => liveAuthorSlots({ stateRoot, now: at })?.cap ?? null,
        authorSignal: row => recordStageSignal(row, { path, keepRows: policy.signalsKeepRows }),
        brain: async () => {
          maxActive = Math.max(maxActive, ++active);
          await Promise.resolve();
          active--;
          return 'Write a synthetic result.';
        },
      };
      await nodeWrite({ dir, now, runId: 'synthetic', policy: fleet, ports: ports as ConductorPorts });
      peak.push(maxActive);

      for (const stage of ['review', 'land', 'release', 'impl', 'test'] as const) {
        const m = expected[stage];
        recordStageSignal({ stage, at: now.toISOString(), waiting: 3, cap: 4, done: 0, refused: {}, waitMinutes: [m - 2, m, m + 2] },
          { path, keepRows: policy.signalsKeepRows });
      }
      prev = stageSlotsTick({ now: now.getTime(), policy, signalRows: readStageSignals(path), prev, hosts: [], ghShareLeft: null }).snapshot;
      if (!writeStageSlotsSnapshot(prev, snapshotPath)) return { ok: false, diff: 'Snapshot write failed' };
    }

    const { stages } = JSON.parse(readFileSync(snapshotPath, 'utf8')) as StageSlotsSnapshot;
    const durations = Object.fromEntries(Object.entries(stages).map(([stage, value]) => [stage, value.waitP50Min]));
    const fail = Object.entries(expected).some(([stage, duration]) => durations[stage] !== duration)
      || stages.author.wired !== true || peak.join(',') !== '2,2,3';
    ctx.recorder.event('sup:stage-slots-wait-p50-author', { durations, peak, author: stages.author });
    return fail ? { ok: false, diff: JSON.stringify({ durations, peak, author: stages.author }) } : { ok: true };
  },
}];
