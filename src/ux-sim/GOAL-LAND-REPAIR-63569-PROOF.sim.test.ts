import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('owner sentences run actions on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63569-'));
  try {
    type ProofScenario = Awaited<ReturnType<typeof runSimWorlds>>['scenarios'][number] & { readonly diff?: string };
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63569', worldId: 'nexus', only: 'SAID-OR-TYPED-RUNS-AN-ACTION', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null }) as Omit<Awaited<ReturnType<typeof runSimWorlds>>, 'scenarios'> & { readonly scenarios: readonly ProofScenario[] };
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.diff])).toEqual([
      ['legacy', 'pass', 'pass', undefined], ['graph', 'pass', 'pass', undefined],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
