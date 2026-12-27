import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as two } from './B9-CORE-49846-2.js';
import { simWorldScenarios as three } from './B9-CORE-49846-3.js';
import { simWorldScenarios as four } from './B9-CORE-49846-4.js';
import { simWorldScenarios as five } from './B9-CORE-49846-5.js';
import { simWorldScenarios as six } from './B9-CORE-49846-6.js';

for (const scene of [...two, ...three, ...four, ...five, ...six]) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'b9-core-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
