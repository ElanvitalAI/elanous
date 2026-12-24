import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const slug = 'goal-fu-main-4085ba951614558f10fd-proof';
const id = 'GOAL-FU-MAIN-4085BA951614558F10FD-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');

test('recovery scene is registered and passes both engines', async () => {
  const module = `src/ux-sim/sim-world/supervisors/${slug}.ts`;
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(row => row.id === id)).toEqual([{ id, module }]);
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-recovery-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, packRoot,
      runId: 'recovery-proof', expectFile: join(packRoot, 'expect/supervisors', `${slug}.json`), expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ engine, expected, actual, verdict }) => ({ engine, expected, actual, verdict })), JSON.stringify(result.scenarios)).toEqual([
      { engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
