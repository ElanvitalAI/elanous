// COST-CAP-NOTICE-CLOSES-AFTER-MIDNIGHT — A cap notice opened before midnight while the closing door is unavailable is closed by the first tick after the door is back
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COST-CAP-NOTICE-CLOSES-AFTER-MIDNIGHT',
    title: 'A cap notice opened before midnight while the closing door is unavailable is closed by the first tick after the door is back',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const root = resRoot(seatState);
      const stateRoot = join(ctx.universeRoot, 'state');
      const graphId = (readGraphFile(resolve(import.meta.dir, '../../../../graphs/triggers/vm-roster.yaml')) as { graph_id: string }).graph_id;
      mkdirSync(join(root, 'vm-roster'), { recursive: true });
      ok((await setOpsValue({ key: 'guardian-spot-workers.yaml#budget.stage_daily_cap_usd', value: 200, by: 'DIRECTOR', why: 'CEO «synthetic»' }, { stateRoot })).ok);

      const open = new Set<string>();
      const readNotice = () => (JSON.parse(readFileSync(join(root, 'vm-roster', 'last-report.json'), 'utf8')) as { capNotice?: string | null }).capNotice ?? null;
      const tick = (
        usd: number,
        at: string,
        door: 'none' | 'raise-only' | 'full',
        stage = 'live',
      ) => {
        const now = new Date(at);
        writeFileSync(join(root, 'vm-roster', 'samples.jsonl'), `${JSON.stringify({ ts: now.toISOString(), host: 'worker', hourlyUsd: usd * 6 })}\n`);
        const incident = door === 'none'
          ? null
          : door === 'raise-only'
            ? { raise: (i: { key: string }) => { open.add(i.key); return 'raised'; } }
            : {
              raise: (i: { key: string }) => { open.add(i.key); return 'raised'; },
              resolve: (key: string) => { open.delete(key); return 'resolved'; },
            };
        runNode('roster-report', { graphId, runId: ctx.scenarioId, input: { stage, vars: { seatState, stateRoot } }, nodeInput: { root } }, { now: () => now, incident });
        return { open: [...open].sort(), capNotice: readNotice() };
      };

      const near22 = 'vm-roster-cap-near:2026-12-22';
      // C1: Notice opens before midnight (23:50 KST) while closing door (resolve) is unavailable.
      const beforeMidnight = tick(161, '2026-12-22T14:50:00.000Z', 'raise-only');
      // C2: Midnight passes (00:10 KST) while door is still unavailable — capNotice must be kept.
      const afterMidnightNoDoor = tick(20, '2026-12-22T15:10:00.000Z', 'none');
      // C3: First tick after the closing door is back (00:20 KST) — pre-midnight notice is closed.
      const afterDoorBack = tick(20, '2026-12-22T15:20:00.000Z', 'full');

      ctx.recorder.event('midnight-close', { beforeMidnight, afterMidnightNoDoor, afterDoorBack });
      deepStrictEqual(beforeMidnight, { open: [near22], capNotice: near22 });
      deepStrictEqual(afterMidnightNoDoor, { open: [near22], capNotice: near22 });
      deepStrictEqual(afterDoorBack, { open: [], capNotice: null });

      // E1: Day changes with cost > cap and only raise available -> pre-midnight notice stays remembered until resolve is back.
      open.clear();
      const near23 = 'vm-roster-cap-near:2026-12-23';
      const over24 = 'vm-roster-cap:2026-12-24';
      const e1Open = tick(161, '2026-12-23T14:50:00.000Z', 'raise-only');
      const e1Shadow = tick(20, '2026-12-23T15:05:00.000Z', 'full', 'shadow');
      const e1OverNoResolve = tick(201, '2026-12-23T15:10:00.000Z', 'raise-only');
      const e1DoorBack = tick(20, '2026-12-23T15:20:00.000Z', 'full');

      ctx.recorder.event('edges', { e1Open, e1Shadow, e1OverNoResolve, e1DoorBack });
      deepStrictEqual(e1Open, { open: [near23], capNotice: near23 });
      deepStrictEqual(e1Shadow, { open: [near23], capNotice: near23 });
      deepStrictEqual(e1OverNoResolve, { open: [near23, over24], capNotice: near23 });
      deepStrictEqual(e1DoorBack, { open: [over24], capNotice: null });

      // U1: Next day reaches warning threshold while raise is available and resolve is unavailable -> keep prior capNotice.
      open.clear();
      const near25 = 'vm-roster-cap-near:2026-12-25';
      const near26 = 'vm-roster-cap-near:2026-12-26';
      const u1Open = tick(161, '2026-12-25T14:50:00.000Z', 'raise-only');
      const u1NextDayWarnNoResolve = tick(161, '2026-12-25T15:10:00.000Z', 'raise-only');
      const u1DoorBack = tick(20, '2026-12-25T15:20:00.000Z', 'full');

      ctx.recorder.event('u1-next-day-warn-raise-only', { u1Open, u1NextDayWarnNoResolve, u1DoorBack });
      deepStrictEqual(u1Open, { open: [near25], capNotice: near25 });
      deepStrictEqual(u1NextDayWarnNoResolve, { open: [near25, near26], capNotice: near25 });
      deepStrictEqual(u1DoorBack, { open: [near26], capNotice: null });

      return { ok: true };
    },
  },
];
