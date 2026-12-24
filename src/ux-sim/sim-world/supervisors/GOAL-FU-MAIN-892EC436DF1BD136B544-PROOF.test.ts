import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-892EC436DF1BD136B544-PROOF.js';

test('readiness recovery proof exercises test, retry and harvest', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'readiness-proof-'));
  const events: string[] = [];
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string) => events.push(name) } } as never)).toEqual({ ok: true });
    expect(events).toEqual(['recovery.test', 'recovery.retry', 'recovery.harvest']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
