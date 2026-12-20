import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './yellow-with-merged-pr-triage.js';

const id = 'GOAL-YELLOW-WITH-MERGED-PR-TRIAGE-PROOF';
const ref = `supervisors/${id}`;
test('C1 proof resolves from contract to registered module and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  const contract = read('docs/goals/YELLOW-WITH-MERGED-PR-TRIAGE.contract.yaml');
  expect(contract.core[0].proof.ref).toBe(ref);
  for (const row of [...contract.core, ...contract.edges, ...contract.universe]) expect(row.proof.ref).toBe(ref);
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/yellow-with-merged-pr-triage.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/yellow-with-merged-pr-triage.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'yellow-merged-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot, seed: 1, recorder: { event: (_k: string, d: unknown) => events.push(d) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(4);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
