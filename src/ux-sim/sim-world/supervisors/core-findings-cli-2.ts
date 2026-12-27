// Partial CORE-FINDINGS-CLI-2 evidence: daily notices survive an unavailable resolve door.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { checkMissionReceiptHarvest } from './core-mission-receipt.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-CLI-2',
  title: 'Unresolved daily cap notices survive midnight',
  async run(ctx) {
    const seatState = join(ctx.universeRoot, 'seat-state');
    const stateRoot = join(ctx.universeRoot, 'state');
    const root = resRoot(seatState);
    mkdirSync(join(root, 'vm-roster'), { recursive: true });
    const graphId = (readGraphFile(resolve(import.meta.dir, '../../../../graphs/triggers/vm-roster.yaml')) as { graph_id: string }).graph_id;
    ok((await setOpsValue({ key: 'guardian-spot-workers.yaml#budget.stage_daily_cap_usd', value: 200, by: 'DIRECTOR', why: 'CEO «synthetic»' }, { stateRoot })).ok);
    const open = new Set<string>();
    const tick = (at: string, usd: number, canResolve: boolean) => {
      const now = new Date(at);
      writeFileSync(join(root, 'vm-roster', 'samples.jsonl'), `${JSON.stringify({ ts: now.toISOString(), host: 'worker', hourlyUsd: usd * 6 })}\n`);
      const incident = {
        raise: (i: { key: string }) => { open.add(i.key); return 'raised'; },
        ...(canResolve ? { resolve: (key: string) => { open.delete(key); return 'resolved'; } } : {}),
      };
      runNode('roster-report', { graphId, runId: ctx.scenarioId, input: { stage: 'live', vars: { seatState, stateRoot } }, nodeInput: { root } }, { now: () => now, incident });
      return [...open].sort();
    };
    deepStrictEqual(tick('2026-12-25T14:50:00Z', 161, false), ['vm-roster-cap-near:2026-12-25']);
    deepStrictEqual(tick('2026-12-25T15:10:00Z', 161, false), ['vm-roster-cap-near:2026-12-25', 'vm-roster-cap-near:2026-12-26']);
    deepStrictEqual(tick('2026-12-25T15:20:00Z', 20, true), ['vm-roster-cap-near:2026-12-26']);
    const final = tick('2026-12-26T15:20:00Z', 20, true);
    ctx.recorder.event('notices-after-second-midnight', { open: final });
    deepStrictEqual(final, []);
    await checkMissionReceiptHarvest(ctx.universeRoot);
    return { ok: true };
  },
}];
