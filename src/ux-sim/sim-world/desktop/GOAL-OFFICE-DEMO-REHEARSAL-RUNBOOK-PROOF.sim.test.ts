import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSimWorldRecorder } from '../recorder.js';
import { runOfficeProof, simWorldScenarios } from './GOAL-OFFICE-DEMO-REHEARSAL-RUNBOOK-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

function context(root: string, id: string): SimWorldScenarioContext {
  return { universeRoot: root, scenarioId: id, world: 'desktop', engine: 'legacy', seed: 1,
    random: () => 0, device: () => { throw Error('No physical device in synthetic proof'); },
    recorder: createSimWorldRecorder({ dir: root, world: 'desktop', scenario: id, engine: 'legacy', seed: 1 }), readProduct: () => { throw new Error('Unexpected product read'); } };
}
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-rehearsal-'));
  try { expect(await scene.run(context(root, scene.id))).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
test('mutation: switching off the three-run loop makes the same proof RED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-rehearsal-mutation-'));
  try {
    const source = readFileSync(resolve(import.meta.dir, '../../../office/demo-rehearsal.ts'), 'utf8');
    const mutant = source.replace("'../../graphs/policies/office-demo-rehearsal.yaml'",
      JSON.stringify(resolve(import.meta.dir, '../../../../graphs/policies/office-demo-rehearsal.yaml')))
      .replace('attempt <= required', 'attempt <= 0');
    expect(mutant).not.toBe(source);
    const file = join(root, 'mutant.ts');
    writeFileSync(file, mutant);
    const { triggerOfficeRehearsal } = await import(pathToFileURL(file).href);
    await expect(runOfficeProof(context(root, 'mutation'), 'proof', triggerOfficeRehearsal)).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
