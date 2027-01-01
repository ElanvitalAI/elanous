// CAUSE-ELSEWHERE-B21C1B1AA1 — Heavy-repair routing in light-repair.ts never permits light placement or clears L3
// Real: lightRepairs, nodePlace, world git repos, ledger. Synthetic: PR list, host login/typecheck ports.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lightRepairs } from '../../../kit/fleet-conductor/light-repair.js';
import { nodeExecution, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-B21C1B1AA1',
    title: 'Heavy-repair routing in light-repair.ts never permits light placement or clears L3',
    async run(ctx) {
      const previous = getTestStateRoot();
      setTestStateRoot(join(ctx.universeRoot, 'test-state'));
      try {
        // Scenario 1: heavy-repair routing (`child = true`) hits a `later` hold (e.g. landHold)
        // Must NOT clear `isolationLevel: 'L3'` and must NOT permit light (`subagent`) placement.
        const w1 = await world(join(ctx.universeRoot, 's1-later'), { 42: { branch: 'fleet/part-42' } });
        const d1 = w1.deps(), l1Path = join(d1.dir, 'ledger.json');
        const l1 = JSON.parse(readFileSync(l1Path, 'utf8')) as { goals: Record<string, GoalRow> };
        Object.assign(l1.goals['LAND-REPAIR-42']!, { isolationLevel: 'L3', childNext: true, notLight: 'too large', attempts: 1 });
        writeFileSync(l1Path, JSON.stringify(l1));
        d1.ports.landHold = () => 'review hold';
        d1.ports.githubLogin = () => false;
        d1.ports.typecheckSlot = () => false;
        d1.ports.missionAvailable = () => ({ door: 'none', why: 'no login' });
        nodeExecution(d1);
        const placed1 = w1.placed();
        const row1 = w1.row('LAND-REPAIR-42');

        // Scenario 2: heavy-repair routing (`child = true`) with non-guarded files on a no-login host
        // Must route as `child-harness` (L3), preserve `isolationLevel` / `notLight` / `childNext`, and never place as `subagent`.
        const w2 = await world(join(ctx.universeRoot, 's2-child'), { 43: { branch: 'fleet/part-43', file: 'src/shared.py' } });
        const d2 = w2.deps(), l2Path = join(d2.dir, 'ledger.json');
        const l2 = JSON.parse(readFileSync(l2Path, 'utf8')) as { goals: Record<string, GoalRow> };
        Object.assign(l2.goals['LAND-REPAIR-43']!, { isolationLevel: 'L3', childNext: true, notLight: 'too large', attempts: 1 });
        writeFileSync(l2Path, JSON.stringify(l2));
        d2.ports.githubLogin = () => false;
        d2.ports.typecheckSlot = () => false;
        d2.ports.missionAvailable = () => ({ door: 'none', why: 'no login' });
        nodeExecution(d2);
        const placed2 = w2.placed();
        const row2 = w2.row('LAND-REPAIR-43');

        // Edge E1: light-repair routing (`child = false`) still clears `isolationLevel` on `later` and places normal light repairs as `subagent`.
        const w3 = await world(join(ctx.universeRoot, 'e1-light'), { 44: { branch: 'fleet/part-44' } });
        const d3 = w3.deps(), g3 = w3.row('LAND-REPAIR-44');
        g3.isolationLevel = 'L3';
        const gate3 = {
          target: () => ({ pr: 44, branch: 'fleet/part-44', head: w3.tip('fleet/part-44') }),
          rightOf: () => ({ right: 'push' as const, why: 'fleet branch' }),
          named: () => ({ title: 'Repair PR #44', labels: [] }),
        };
        d3.ports.landHold = () => 'review hold';
        const fit3 = lightRepairs(d3, { goals: { [g3.id]: g3 }, batches: {}, pregates: {} } as never, [g3], gate3, 1, () => {}, false);
        const lightClearedOnLater = fit3.size === 0 && g3.isolationLevel === undefined;

        const w4 = await world(join(ctx.universeRoot, 'e1-subagent'), { 45: { branch: 'fleet/part-45' } });
        const placed4 = w4.placed();

        const got = {
          s1Placed: placed1.map(p => p.kind),
          s1Isolation: row1.isolationLevel ?? null,
          s1NotLight: row1.notLight ?? null,
          s2Placed: placed2.map(p => p.kind),
          s2Isolation: row2.isolationLevel ?? null,
          s2NotLight: row2.notLight ?? null,
          s2ChildNext: row2.childNext ?? false,
          lightClearedOnLater,
          e1Subagent: placed4.map(p => p.kind),
        };
        ctx.recorder.event('cause-elsewhere-b21c1b1aa1', got);

        if (placed1.length !== 0 || row1.isolationLevel !== 'L3') {
          return simWorldFailure('heavy-repair later hold must not clear isolationLevel or place light', JSON.stringify(got));
        }
        if (placed2.length !== 1 || placed2[0]?.kind !== 'child-harness' || row2.isolationLevel !== 'L3' || row2.notLight !== 'too large' || !row2.childNext) {
          return simWorldFailure('heavy-repair child routing must place child-harness without clearing heavy markers', JSON.stringify(got));
        }
        if (!lightClearedOnLater || placed4.length !== 1 || placed4[0]?.kind !== 'subagent') {
          return simWorldFailure('light-repair routing must remain unchanged', JSON.stringify(got));
        }
        return { ok: true };
      } finally {
        setTestStateRoot(previous ?? null);
      }
    },
  },
];
