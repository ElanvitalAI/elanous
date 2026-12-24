import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { evaluateTestRun, simWorldScenarios } from './GOAL-FU-MAIN-C0027E525E6770D5A97B-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

const id = 'GOAL-FU-MAIN-C0027E525E6770D5A97B-PROOF';
const name = 'RELEASE-APPEND-SCOPE-SKIP: export-check resume plans only the verified JSON reader test';

test('proof requires a positive count and a successful exit', () => {
  const green = `(pass) ${name} [1ms]\n 17 pass\n 0 fail\n`;
  expect(evaluateTestRun(0, green)).toBe(true);
  expect(evaluateTestRun(1, green)).toBe(false);
  expect(evaluateTestRun(null, green)).toBe(false);
  expect(evaluateTestRun(0, '0 pass\n0 fail')).toBe(false);
  expect(evaluateTestRun(0, `(fail) ${name}\n17 pass\n1 fail`)).toBe(false);
});

test('scenario returns a promise as required by the kernel contract', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-c002-promise-'));
  try {
    const ctx = { universeRoot: stateRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const result = simWorldScenarios[0]!.run(ctx);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 150_000);

test('registered proof executes the named test in the supervisors world', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C0027E525E6770D5A97B-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-c002-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id,
      expectBaseFile: null, runId: `${id}-test`, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict]))
      .toEqual([[id, 'green', 'pass', 'pass']]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 150_000);
