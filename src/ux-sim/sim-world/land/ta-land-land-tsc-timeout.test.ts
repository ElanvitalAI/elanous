import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ta-land-land-tsc-timeout.js';

test('landing check scene exercises the real remote check', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-tsc-scene-'));
  const events: Record<string, unknown>[] = [];
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event: (_kind: string, data: Record<string, unknown>) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events[0]).toMatchObject({
      baseLock: { lockTimeout: true },
      freeLock: 'passed',
      baseLockWaitSec: 120, // graphs/policies/land-checks-remote.yaml slots.wait_sec
      terminated: { rc: 0, tried: ['unmeasured', 'passed'] },
      typeError: { rc: 1, tried: ['failed'] },
    });
    expect(events[1]).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(String(events[1]?.stdout))).toMatchObject({ ok: true, scenarios: 1, counts: { pass: 1 } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
