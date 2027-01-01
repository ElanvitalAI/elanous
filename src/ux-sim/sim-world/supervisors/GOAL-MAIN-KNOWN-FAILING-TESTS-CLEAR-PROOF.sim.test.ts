import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-KNOWN-FAILING-TESTS-CLEAR-PROOF.js';

import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';

test('a confirmed main failure reaches a real fleet launch and clears only after landing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-tests-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx = {
      universeRoot,
      seed: 1,
      recorder: { event(name: string, data: unknown) { events.push({ name, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual({
      name: 'land.known-tests',
      data: { count: 1, launches: 1, after: 0 },
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('mission-only evidence and train exclusions reach LAND, with no second ratchet launch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'known-main-'));
  try {
    const main = 'e'.repeat(40);
    const gate = mainRatchetGate(root, () => main, async () => []);
    const store = createMissionOutStore(root);
    const outputPath = join(root, 'out');
    const m = store.create({ agent: 'codex', cwd: root, prompt: 'fixture', outputPath, targetOutputPath: outputPath + '.done' });
    writeFileSync(outputPath, 'also fails on main: fixture.test.ts > first\nMAIN_FAIL: fixture.test.ts > first');
    await store.complete(m.missionId);
    await gate.observe({ event: 'train.main-red', main, names: ['fixture.test.ts > second'], signature: '["test",1,["(fail) second"]]' });
    const red = { rc: 1, out: 'RATCHET_TEST (fail) fixture.test.ts > third [3ms]' };
    expect((await gate.compare(main, red, async () => red)).rc).toBe(0);
    // The made-up test file is on this made-up main; without it the report of the mission would belong to its own branch.
    const git = ((args: readonly string[]) => args[0] === 'ls-tree' ? { status: 0, stdout: 'fixture.test.ts\n', stderr: '' } : { status: 1, stdout: '', stderr: '' }) as never;
    const rows = await knownTestTick(root, new Date(), undefined, git);
    expect(rows.map(r => r.testId).sort()).toEqual(['fixture.test.ts > first', 'fixture.test.ts > second', 'fixture.test.ts > third']);
    expect(rows.find(r => r.testId === 'fixture.test.ts > third')?.goalId).toBe('MAIN-RED-EEEEEEEEEEEE');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    // One mission on one server saw the first test red: it is known, and its repair waits for a second server.
    const goals = () => Object.keys(readLedger({ dir }).goals).sort(), first = rows.find(r => r.testId === 'fixture.test.ts > first')!;
    expect(goals()).toEqual(rows.filter(r => r !== first).map(r => r.goalId).sort());
    reportTests(root, 'pregate:fixture', new Date(), [first.testId], undefined, undefined, 'fixture-other-server');
    await knownTestTick(root, new Date());
    expect(goals()).toEqual(rows.map(r => r.goalId).sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
