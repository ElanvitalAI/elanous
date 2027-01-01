import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-RECOVERY-6E925F0ACF55B154CB53-1769-PROOF';
const slug = id.toLowerCase();

test('runtime-root fixture is registered and runs on both engines without claiming trigger repair', async () => {
  const pack = parse(readFileSync(resolve(import.meta.dir, `worlds/packs/supervisors/${slug}.yaml`), 'utf8'));
  expect(pack.scenarios).toEqual([{ id, module: `src/ux-sim/sim-world/supervisors/${slug}.ts` }]);
  const expected = JSON.parse(readFileSync(resolve(import.meta.dir, `worlds/expect/supervisors/${slug}.json`), 'utf8'));
  expect(expected.entries[`supervisors/${id}`].expect).toBe('red');
  const root = mkdtempSync(join(tmpdir(), 'recovery-runtime-root-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'runtime-root', worldId: 'supervisors', only: id,
      seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.diffFirstLine])).toEqual([
      ['legacy', 'fail', 'actual deployed trigger command and failure evidence unavailable; fixture alone cannot prove recovery'],
      ['graph', 'fail', 'actual deployed trigger command and failure evidence unavailable; fixture alone cannot prove recovery'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
