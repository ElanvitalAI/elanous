import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './PHONE-SHORTCUT-WELCOMES-GUESTS.js';
import type { SimWorldScenarioContext } from '../types.js';

const scene = simWorldScenarios[0]!;
async function run(seed: number, source?: string) {
  const root = mkdtempSync(join(tmpdir(), 'phone-shortcut-test-'));
  try {
    return await scene.run({ universeRoot: root, seed, readProduct: (path: string) => source ?? readFileSync(path, 'utf8') } as SimWorldScenarioContext);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

for (const seed of [1, 2, 3]) {
  test(`phone greeting reaches both screens, seed ${seed}`, async () => {
    expect(await run(seed)).toEqual({ ok: true });
  }, 20_000);
}

test('missing intent wiring is reported as a regression', async () => {
  const result = await run(1, '');
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.diff).toContain('expected the App Intent to invoke Greeting and the device door; observed missing wiring');
});
