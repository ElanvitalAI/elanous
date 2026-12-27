import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GREEN-SAYS-ITS-GRADE.js';

for (const seed of [1, 2]) test(`GREEN-SAYS-ITS-GRADE seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), `green-grade-${seed}-`));
  try {
    const result = await simWorldScenarios[0]!.run({ seed, universeRoot: root, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
