import { expect, test } from 'bun:test';
import { sensitiveCases, sensitiveVerdict, simWorldScenarios } from './GREEN-RECEIPT-CARRY-STACKED-PARENT-LANDED-SENSITIVE.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const { name, path } of sensitiveCases) {
  test(`${name}: unchanged child review is remeasured after another main commit touches the file`, () => {
    const result = sensitiveVerdict(path);
    expect(result.verdict).toBe('rerun');
    expect(result.evidence.rereviewPaths).toContain(path);
  }, 60_000);
}
test('the scene reports both independently measured paths', async () => {
  const ctx = { recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 60_000);
