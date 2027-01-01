import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './fu-main-7eed68bb7871cdf4272f-rest-open.js';
import type { SimWorldScenarioContext } from '../types.js';

const slug = 'fu-main-7eed68bb7871cdf4272f-rest-open';
const id = 'FU-MAIN-7EED68BB7871CDF4272F-REST-OPEN';
const packRoot = resolve(import.meta.dir, '../../worlds');

test('auth recovery scenario honors the asynchronous scenario contract', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
  const outcome = simWorldScenarios[0]!.run(ctx);
  expect(outcome).toBeInstanceOf(Promise);
  expect(await outcome).toEqual({ ok: true });
  expect(events).toEqual(['auth-recovery.test', 'auth-recovery.test']);
// source: src/ux-sim/sim-world/supervisors/fu-main-7eed68bb7871cdf4272f-rest-open.test.ts
}, 120000);

test('auth recovery scene is registered and passes both engines', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(row => row.id === id)).toEqual([{
    id, module: `src/ux-sim/sim-world/supervisors/${slug}.ts`, packages: ['apps/desktop'],
  }]);
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'auth-recovery-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, packRoot,
      runId: 'auth-recovery-proof', expectFile: join(packRoot, 'expect/supervisors', `${slug}.json`), expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ engine, expected, actual, verdict }) => ({ engine, expected, actual, verdict })), JSON.stringify(result.scenarios)).toEqual([
      { engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: src/ux-sim/sim-world/supervisors/goal-fu-main-fccec746b2fe4db5e756-proof.test.ts
}, 120000);
