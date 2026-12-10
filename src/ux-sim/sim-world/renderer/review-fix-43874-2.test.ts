import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-fix-43874-2.js';
import type { SimWorldScenarioContext } from '../types.js';

test('links during loading: latest delivered after renderer readiness, no initial-link replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-fix-43874-'));
  const steps: string[] = [];
  try {
    const ctx = {
      universeRoot: root,
      scenarioId: 'REVIEW-FIX-43874-2',
      recorder: { step: (step: string) => steps.push(step), event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(steps).toEqual(['latest-link-delivered']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
