import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { landTickBudgetFailures, runLandTickBudget } from './land-tick-budget.js';

test('S2: the landing auditor heals every class with an owner row, verifies and climbs the succession', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-landing-audit-'));
  try {
    expect(landTickBudgetFailures(runLandTickBudget(root))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
