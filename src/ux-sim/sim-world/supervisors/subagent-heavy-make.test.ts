import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './subagent-heavy-make.js';
import { createSimWorldRecorder } from '../recorder.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'heavy-make-'));
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
    expect(await scene.run({ universeRoot, recorder, world: 'supervisors', scenarioId: scene.id,
      engine: 'legacy', seed: 1, random: () => 0, device: () => { throw new Error('No device'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HeavyMake, loadHeavyMakePolicy } from '../../../agent/heavy-make.js';

test('a spent token budget prevents the next effect and propagates cancellation', async () => {
  const heavy = new HeavyMake({ testFiles: ['unit.test.ts'] }, process.cwd(), new AbortController().signal,
    { ...loadHeavyMakePolicy(), tokens: 1 });
  let effects = 0;
  await expect(heavy.run(async () => {
    await heavy.tool(async () => { effects++; heavy.usage({ inputTokens: 1 }); });
    await heavy.tool(async () => { effects++; });
    return 'Done';
  }, () => {})).rejects.toThrow('token budget exhausted');
  expect(effects).toBe(1);
  expect(heavy.signal.aborted).toBe(true);
});

test('test timeout kills a busy test process and never releases GREEN', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'heavy-test-timeout-'));
  const heavy = new HeavyMake({ testFiles: ['unit.test.ts'] }, cwd, new AbortController().signal,
    { ...loadHeavyMakePolicy(), test_ms: 100 });
  try {
    for (const file of heavy.files) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), file === 'unit.test.ts'
        ? "import {test} from 'bun:test'; test('busy',()=>{while(true){};});"
        : "import {test,expect} from 'bun:test'; test('fixture contract',()=>expect(true).toBe(true));");
    }
    await expect(heavy.run(async () => 'Done', () => {})).rejects.toThrow('test timeout');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
