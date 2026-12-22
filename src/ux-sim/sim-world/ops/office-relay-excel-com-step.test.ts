import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './office-relay-excel-com-step.js';

test('Excel report extracts Stock, writes B2 and records the saved workbook hash', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'excel-report-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: {
      event(name: string, row: unknown) { events.push([name, row]); },
    } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual(['excel.hash', {
      algorithm: 'sha256', digest: 'aab2bb0474dd679e05c7da0f484441f49a360e5d2cb2f6aa019b783573e8fdf3',
    }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
