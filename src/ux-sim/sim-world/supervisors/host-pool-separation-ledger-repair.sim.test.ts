import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './host-pool-separation-ledger-repair.js';

test('HOST-POOL-SEPARATION-LEDGER-REPAIR · seeds 1..5 green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-host-pool-repair-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'HOST-POOL-SEPARATION-LEDGER-REPAIR',
      seed: 1,
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); }, step: () => {} },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['HOST-POOL-SEPARATION-LEDGER-REPAIR']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'host-pool-separation-ledger-repair')?.data as { rows: Array<{ seed: number }> }).rows;
    expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
