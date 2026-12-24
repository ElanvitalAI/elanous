import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-52665729DF75F9FF91C2-PROOF.js';

const id = 'GOAL-FU-MAIN-52665729DF75F9FF91C2-PROOF';

test('thread-death proof returns a promise as required by the scenario contract', async () => {
  const events: { name: string; data: unknown }[] = [];
  const result = simWorldScenarios[0]!.run({ recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as Parameters<typeof simWorldScenarios[0]['run']>[0]);
  expect(result).toBeInstanceOf(Promise);
  expect(await result).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ name: 'recovery.test-failure', data: { status: 0, testFile: 'src/ux-sim/sim-world/fleet/subagent-no-stall.test.ts', testName: 'SUBAGENT-NO-STALL-THREAD-DIES passes in both SimKit engines' } });
  expect((events[0]!.data as { output: string }).output).toMatch(/\b1 pass\b/);
  expect((events[0]!.data as { output: string }).output).toMatch(/\b0 fail\b/);
}, 60_000);

test('thread-death proof is registered and runs the real scene in both engines', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-52665729-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot, runId: 'proof', expectBaseFile: null, isolate: 'sandbox', packKillMs: 30_000 });
    expect(result.scenarios.map(s => [s.engine, s.verdict]), JSON.stringify(result.scenarios)).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
