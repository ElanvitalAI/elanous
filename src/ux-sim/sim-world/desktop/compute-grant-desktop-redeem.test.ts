import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './compute-grant-desktop-redeem.js';
import type { SimWorldScenarioContext } from '../types.js';

test('landing link click → Accept screen → persisted seat → live credit badge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grant-desktop-'));
  const steps: string[] = [];
  try {
    const ctx = {
      universeRoot: root,
      scenarioId: 'COMPUTE-GRANT-DESKTOP-REDEEM',
      recorder: { step: (step: string) => steps.push(step), event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(steps).toEqual(['link-click', 'accept-screen', 'credit-badge']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
