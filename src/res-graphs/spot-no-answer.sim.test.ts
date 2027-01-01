import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/ops/spot-no-answer.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('the simulated machine cannot pass an unread note or an unanswered think', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-no-answer-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
