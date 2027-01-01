import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-65455-PROOF.js';

test('recovery scene runs both original and live gate checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-65455-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (kind: string) => events.push(kind) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContain('gate-verdict.avoided-draining');
    expect(events).toContain('gate-verdict.multi-host-checks');
    expect(events).toContain('verdict.zero-room');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
// source: #65455 — the live gate proof processes its existing batch of jobs.
}, 60_000);
