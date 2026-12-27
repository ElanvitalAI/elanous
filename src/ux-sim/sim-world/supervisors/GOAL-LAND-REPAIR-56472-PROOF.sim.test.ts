import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-56472-PROOF.js';

test('GOAL-LAND-REPAIR-56472-PROOF · merged head lands only with same-head green receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-land-repair-56472-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-LAND-REPAIR-56472-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-LAND-REPAIR-56472-PROOF']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const ev = events.find((e) => e.kind === 'goal.land.repair.56472.proof')?.data as { attempts: string[] } | undefined;
    expect(ev?.attempts).toEqual(['green']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
