import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './machine-lifecycle-scale-out.js';

for (const seed of [1, 2, 3]) test(`MACHINE-LIFECYCLE-SCALE-OUT measures the shipped facts tick (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), `machine-lifecycle-scale-out-${seed}-`));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as never);
    if (!result.ok) throw Error(`expected shipped lifecycle outcomes; observed ${result.diff}`);
    expect(result.ok).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
