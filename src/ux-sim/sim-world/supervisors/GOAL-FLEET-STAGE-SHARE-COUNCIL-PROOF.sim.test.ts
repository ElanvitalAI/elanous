// No process lifecycle changes. setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { buildOverlapMap, loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { rowLive } from '../../../kit/ops-values/index.js';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { foldStageTable } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';

test('TC review spike gives reviews the turns after the first, new work keeps its floor, clearing restores implementation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-share-'));
  try {
    const start = Date.now();
    const map = buildOverlapMap([], loadOverlapPolicy(), loadLivenessPolicy(), start, () => []);
    const ctx = { input: { vars: { stateRoot: root } }, nodeInput: { operation: 'gather' }, outputs: {} };
    const tick = async (minute: number, reviewWaiting: number) => {
      const now = start + minute * 60000;
      const table = foldStageTable({ reviewers: [], claimable: 100, handsWorking: 10, handsLive: 10,
        idleWithWork: 0, submitsPerHour: 100, pregateGreensPerHour: 100, pregateRedsPerHour: 0,
        pregateWaiting: 0, pregateRoom: 8, reviewWaiting, reviewRequestsPerHour: 100, reviewResultsPerHour: 0,
        trainTakenPerHour: 0, landsPerHour: 2, trainQueue: 0, flow: { impl: { queue: 1 }, pregate: { running: 0 }, judge: { queue: 0 } }, // every queue the share weighs was read
        window: { taken: 0, landed: 0, reviewResults: 0, reviewPassed: 0, pregateDone: 0,
          pregateGreen: 0, submits: 0, handsWorkingMean: 10 } }, 50, loadStageCapacity(undefined, undefined, root), now);
      writeTable(root, table);
      await runFlowNode(ctx, now, { map, version: null, unmeasured: [] }, () => {});
      const rows = resolveOpsValues(root).rows.filter(r => r.key === 'fleet-conductor.yaml#mix.stage_share');
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.by).toBe('TC');
      expect(rowLive(row, now)).toBeTrue();
      expect(rowLive(row, Date.parse(row.until!))).toBeFalse();
      const policy = loadFleetConductorPolicy(undefined, root);
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const goals: Record<string, GoalRow> = {};
      for (const id of ['BUILD-X', 'BUILD-Y', 'REVIEW-X']) goals[id] = {
        id, title: id, version: 'test', kind: kindOf(id, policy), world: 'ops', priority: 'P0',
        // 출처: 내부 문서 `SIMKIT` §1 · synthetic fresh goal, no prior launch attempts
        done: '', goal: `Task: Complete ${id}`, route: 'goal', why: '', status: 'verified', attempts: 0, at: new Date(now).toISOString(), triedHosts: [],
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const launched: string[] = [];
      const ports = {
        hosts: () => [root.split('/').pop()], accountPin: () => ({ account: null, why: '' }),
        launch: (_host: string, _batch: string, work: { id: string }[]) => {
          launched.push(...work.map(g => g.id));
          return { ok: true, detail: '' };
        },
      } as unknown as ConductorPorts;
      nodePlace({ dir, now: new Date(now), runId: String(minute), policy, ports });
      return { first: launched.slice(0, 2), share: policy.mix.stageShare };
    };
    const before = await tick(0, 0);
    expect(before).toMatchObject({ first: ['BUILD-X', 'BUILD-Y'], share: { impl: 1, review: 0, repair: 0,
      'cheap-check': 0, cleanup: 0, 'judge-evidence': 0 } });
    const spike = await tick(1, 200);
    expect(spike.share!.review).toBeCloseTo(0.4, 9);
    expect(spike.share!.impl).toBeCloseTo(0.6, 9);
    expect(spike.first).toEqual(['BUILD-X', 'REVIEW-X']);
    expect(await tick(2, 0)).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
