import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { proveOfficeWalk, simWorldScenarios } from './office-qa-installer-walk.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-walk-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mutation: removing the capture receipt makes the same proof RED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-walk-mutation-'));
  try {
    const source = new URL('../../../office-qa/installer-walk.ts', import.meta.url);
    const original = readFileSync(source, 'utf8');
    const mutant = original.replace("await clone.emit(row('capture', 'step-complete', { step: stepNumber, captureHandle }));", '/* capture receipt removed */')
      .replace("'../graph-runner/capability-providers/computer-use-recipe.js'", JSON.stringify(new URL('../../../graph-runner/capability-providers/computer-use-recipe.ts', import.meta.url).href))
      .replace("'../kit/ops-values/reader.js'", JSON.stringify(new URL('../../../kit/ops-values/reader.ts', import.meta.url).href))
      .replace("from 'yaml'", `from ${JSON.stringify(import.meta.resolve('yaml'))}`);
    expect(mutant).not.toBe(original);
    const file = join(root, 'mutant.ts');
    writeFileSync(file, mutant);
    const { runOfficeQaFarm } = await import(pathToFileURL(file).href);
    await expect(proveOfficeWalk({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext,
      'happy', runOfficeQaFarm)).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
