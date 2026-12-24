import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-D1A4B47EE2AA93C3D103-PROOF.js';

test('recovery test passes after pinned retry and open PR harvest', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-d1a4-'));
  const events: string[] = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string) => events.push(name) } } as never);
    expect(events).toEqual(['recovery.retry', 'recovery.harvest', 'recovery.test']);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
