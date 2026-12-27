import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-KNOWN-FAILING-TESTS-CLEAR-PROOF.js';

import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';

test('a confirmed main failure reaches a real fleet launch and clears only after landing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-tests-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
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
    const rows = await knownTestTick(root, new Date());
    expect(rows.map(r => r.testId).sort()).toEqual(['fixture.test.ts > first', 'fixture.test.ts > second', 'fixture.test.ts > third']);
    expect(rows.find(r => r.testId === 'fixture.test.ts > third')?.goalId).toBe('MAIN-RED-EEEEEEEEEEEE');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    expect(Object.keys(readLedger({ dir }).goals).sort()).toEqual(rows.map(r => r.goalId).sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
