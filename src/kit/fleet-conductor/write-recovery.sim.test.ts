import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/fleet-conductor-write-recovery.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('the resident graph reports after a write timeout and processes the deferred goal on its next tick', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-write-recovery-'));
  try {
    const events: string[] = [];
    const ctx = {
      universeRoot,
      recorder: { step: () => undefined, event: (kind: string) => { events.push(kind); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['authoring.timeout-injected', 'conductor.tick', 'conductor.tick', 'conductor.judgment']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
