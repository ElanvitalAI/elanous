import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF.js';

test('daily KPI: real receipt ingestion → public hint/KPI commands → pinned daily rows', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-completion-kpi-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
