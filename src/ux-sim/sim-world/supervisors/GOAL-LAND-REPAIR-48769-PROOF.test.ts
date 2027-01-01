import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-48769-PROOF.js';

test('GOAL-LAND-REPAIR-48769-PROOF runs cleanly on merged main and preserves both behaviours', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-48769-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    universeRoot: root,
    recorder: { event(kind: string, data: unknown) { events.push({ kind, data }); } },
  } as unknown as SimWorldScenarioContext;
  try {
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events).toEqual([{
      kind: 'land-repair-48769',
      data: {
        settlement: {
          firstBoarded: [3],
          reboarded: [1],
          explicitBoarded: [1],
          resolverPreserved: [4, 5],
          fencedIntact: true,
        },
        takes: [['A', [1, 2]], ['B', [4]], ['B-after-release', [3]], ['cold', [3]], ['push', [1, 2]], ['explicit', [2]]],
      },
    }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
