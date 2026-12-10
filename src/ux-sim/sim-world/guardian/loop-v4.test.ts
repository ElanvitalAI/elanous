import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { GuardianLoopV4Evidence } from './loop-v4.js';

const packRoot = join(import.meta.dir, '..', '..', 'worlds');
const scene = 'LOOP-V4-WAVE2-GUARDIAN';

test('GUARDIAN loop v4 satisfies budget, detached job KPIs, and RUN-DOCTOR stall detection on seeds 1-5 and both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-loop-v4-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { rows } = await runSimWorldPackInProcess({
        world: 'guardian',
        packRoot,
        only: scene,
        seed,
        engine: 'both',
        expectFile: join(packRoot, 'expect', 'guardian.json'),
        expectBaseFile: null,
        runDir: join(root, String(seed)),
      });
      expect(rows.map(row => [row.scenario, row.engine, row.actual, row.verdict])).toEqual([
        [scene, 'legacy', 'pass', 'pass'],
        [scene, 'graph', 'pass', 'pass'],
      ]);
      for (const row of rows) {
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line) as { kind: string; data: GuardianLoopV4Evidence });
        const ev = events.find(e => e.kind === 'guardian.loop-v4')?.data;
        expect(ev).toMatchObject({
          subDetachedPolicy: 1,
          pulseBudgetSec: 240,
          liveSubLaunchEnabled: true,
          liveSubBudgetMs: 60_000,
          liveSubRetryMax: 1,
          detachedTick1Spawned: 0,
          detachedRetryInFlight: true,
          detachedTick3Incidents: ['pulse'],
          subsKpiBreached: 1,
          stallOwnersTimeline: [[], [], ['RUN-DOCTOR'], ['RUN-DOCTOR']],
        });
        expect(ev!.budgetDeferredCount).toBe(ev!.budgetRecoveredCount);
        expect(ev!.budgetRecoveredCount > 0).toBe(true); // Source: 내부 문서 `LOOP-AGENT-V4` (100s slow subs overflow 240s budget)
        expect(ev!.detachedTick1RunningJobs).toBe(10);
        expect(ev!.detachedTick2OkJobs).toBe(9);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // Source: 10 sub-agents × 5 seeds × 2 engines in-process SimKit run budget
}, 120_000);
