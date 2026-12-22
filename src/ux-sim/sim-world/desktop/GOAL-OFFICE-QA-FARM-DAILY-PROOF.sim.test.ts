import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveFarm } from './GOAL-OFFICE-QA-FARM-DAILY-PROOF.js';

for (const edge of ['PROOF', 'BOOT-LOSS', 'STALE-BASE', 'MISSING-BUILD'] as const) {
  test('farm entry: ' + edge, async () => { await proveFarm(edge); });
}
test('mutation: disabling failed-clone revert makes the same edge RED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-farm-mutation-'));
  try {
    const source = new URL('../../../office-qa/farm.ts', import.meta.url);
    const original = readFileSync(source, 'utf8');
    const needle = 'await ports.revert(clone.handle);';
    expect(original.includes(needle)).toBe(true);
    const mutated = original.replace(needle, '')
      .replace("'yaml'", JSON.stringify(import.meta.resolve('yaml')))
      .replace("'../land-graph/win-real-machine.js'", JSON.stringify(new URL('../../../land-graph/win-real-machine.ts', import.meta.url).pathname))
      .replace("'../kit/ops-values/reader.js'", JSON.stringify(new URL('../kit/ops-values/reader.ts', source).pathname));
    const file = join(root, 'mutated.ts');
    writeFileSync(file, mutated);
    const { farmScheduler } = await import(file);
    await proveFarm('PROOF', farmScheduler);
    await expect(proveFarm('BOOT-LOSS', farmScheduler)).rejects.toThrow('Expected values to be strictly deep-equal');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
