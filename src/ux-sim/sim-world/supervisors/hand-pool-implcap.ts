import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { handPoolSnapshotPath, measureHandPool, writeHandPoolSnapshot } from '../../../kit/hand-pool-scale/live.js';
import { implSignalOf, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy, stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';
import { HandPoolWorld, iso } from './hand-pool-scale.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-POOL-IMPLCAP-UNIT-MISMATCH',
  title: 'Seventeen live hands and two opening slots can scale under sustained demand',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-hand-pool-implcap-'));
    try {
      const world = new HandPoolWorld(17);
      world.demand(479);
      for (let sample = 0; sample < 3; sample += 1) {
        world.tick(5);
        world.demand(479);
      }
      const { now } = world;
      const cap = 2;
      const prev = { at: iso(now), stages: { impl: { cap } } };
      const slotsPath = stageSlotsSnapshotPath(stateRoot);
      mkdirSync(dirname(slotsPath), { recursive: true });
      writeFileSync(slotsPath, JSON.stringify(prev));
      const ledger = join(stateRoot, 'ledger.jsonl');
      writeFileSync(ledger, world.facts.map((fact) => JSON.stringify(fact)).join('\n') + '\n');
      const tick = await measureHandPool({ now, stateRoot, ledger, pool: [...world.hands.values()] });
      const path = handPoolSnapshotPath(stateRoot);
      if (!writeHandPoolSnapshot(tick, { stage: 'live', actions: [] }, path)) {
        return { ok: false, reason: 'guardian snapshot write failed', diff: '' };
      }
      const { plan } = JSON.parse(readFileSync(path, 'utf8')) as { plan: typeof tick.plan };

      const policy = liveStageSlotsPolicy();
      const stagePlan = (done: number, refused: Record<string, number>, measured: number) => stageSlotsTick({
        now, policy, prev, hosts: [], ghShareLeft: null,
        throughput: { greens_per_hour: { measured, target: 10 } },
        signalRows: [implSignalOf({ waiting: 479, cap, done, refused }, new Date(now))],
      }).implPlan;
      const sparse = stagePlan(0, { 'first-turn-fail': 4 }, 10);
      const behind = stagePlan(0, {}, 0);
      const sparseBehind = stagePlan(0, { 'first-turn-fail': 4 }, 0);
      const loss = stagePlan(0, { 'first-turn-fail': 5 }, 10);
      const observed = { live: world.liveCount(), implCap: tick.implCap, ready: tick.usage.waiting.ready, plan, sparse, behind, sparseBehind, loss };
      ctx.recorder.event('sup:hand-pool-implcap', observed);
      if (tick.implCap !== cap || tick.usage.waiting.ready !== 479 || plan.up !== 2 || plan.blocked === 'max'
        || /blocked:max|손 \d+ = 상한 1\b/u.test(plan.why)
        || sparse?.cap !== 2 || behind?.cap !== 2 || sparseBehind?.cap !== 2 || loss?.cap !== 1) {
        return { ok: false, reason: 'pool growth or implementation slot guard failed', diff: JSON.stringify(observed) };
      }
      return { ok: true };
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  },
}];
