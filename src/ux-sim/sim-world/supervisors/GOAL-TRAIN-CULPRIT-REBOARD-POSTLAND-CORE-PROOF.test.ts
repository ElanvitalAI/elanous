import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { proveConcurrentPushRefusalSettlement, simWorldScenarios } from './GOAL-TRAIN-CULPRIT-REBOARD-POSTLAND-CORE-PROOF.js';

test('settling refused train rows preserves concurrent replacements and appends without losing healthy picks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-refused-settle-'));
  try {
    const summary = await proveConcurrentPushRefusalSettlement(root);
    expect(summary).toEqual({
      firstBoarded: [3],
      reboarded: [1],
      explicitBoarded: [1],
      resolverPreserved: [4, 5],
      fencedIntact: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sim scenario runs cleanly and records deterministic settlement summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-refused-settle-scene-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    universeRoot: root,
    recorder: { event(kind: string, data: unknown) { events.push({ kind, data }); } },
  } as unknown as SimWorldScenarioContext;
  try {
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events).toEqual([{
      kind: 'train-refused-settle',
      data: {
        firstBoarded: [3],
        reboarded: [1],
        explicitBoarded: [1],
        resolverPreserved: [4, 5],
        fencedIntact: true,
      },
    }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
