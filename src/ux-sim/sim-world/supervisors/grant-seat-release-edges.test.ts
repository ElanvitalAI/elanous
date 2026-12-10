import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './grant-seat-release-edges.js';

test('GRANT-SEAT-RELEASE-EDGES: release/undo/pending-mint/hash-only sync retry invariants hold', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map((e) => e.kind)).toEqual([
    'u1-config-and-disable-recovery',
    'c1-unsupported-release',
    'e1-foreign-owner-and-second-key',
    'e2-pending-and-hash-retry',
  ]);
});
