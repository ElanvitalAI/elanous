import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-UNEXPECTED-SCREEN-DRYRUN-LIVE-PROOF.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-unexpected-live-'));
    try {
      const events: unknown[] = [];
      const ctx = { universeRoot, recorder: { event(name: string, data: unknown) { events.push([name, data]); } } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(ctx)).toEqual({ ok: true });
      expect(events).toEqual([['rtcu.unexpected-screen.dryrun-live', {
        live: 1, executed: 0, planRows: 1, status: 'draft', receipt: 'fail',
      }]]);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
