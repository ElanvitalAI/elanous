import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './windows-setup-stray-windows.js';
import type { SimWorldScenarioContext } from '../types.js';

test('WIN-SETUP-STRAY-WINDOWS finishes desktop setup after scheduled or manual restart', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'windows-setup-'));
  const events: Array<[string, unknown]> = [];
  const recorder = { event: (name: string, data: unknown) => { events.push([name, data]); } };
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder } as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events.map(([name]) => name)).toEqual([
      'desktop.restart-scheduled', 'desktop.setup-process-exit', 'desktop.setup-complete',
      'desktop.restart-scheduled', 'desktop.setup-process-exit', 'desktop.setup-complete',
    ]);
    expect(events.filter(([name]) => name === 'desktop.restart-scheduled').map(([, data]) => data))
      .toEqual([{ restartScheduled: false }, { restartScheduled: true }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
