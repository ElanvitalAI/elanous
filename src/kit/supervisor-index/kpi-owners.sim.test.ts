// KPI-OWNERS-DETECTORS-DISPOSITION — focused sim-world verification covering:
//  - owned (1 owner) detector registers,
//  - unowned, unknown-owner, multi-owner (2 primaries), and empty-owner detectors are refused & recorded in receipt,
//  - exception fire case/card attribution + burst KPI incident lifecycle + shipped-tree zero-orphan accountability.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/kpi-owners.js';
import type { SimWorldScenario } from '../../ux-sim/sim-world/types.js';

type SimWorldCtx = Parameters<SimWorldScenario['run']>[0];

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeContext(seed: number): { ctx: SimWorldCtx; recorded: Array<{ event: string; data: Record<string, unknown> }> } {
  const universeRoot = mkdtempSync(join(tmpdir(), `kpi-owners-sim-${seed}-`));
  dirs.push(universeRoot);
  const recorded: Array<{ event: string; data: Record<string, unknown> }> = [];
  const ctx = {
    seed,
    universeRoot,
    recorder: {
      event(event: string, data: Record<string, unknown> = {}) {
        recorded.push({ event, data });
      },
    },
  } as unknown as SimWorldCtx;
  return { ctx, recorded };
}

test('KPI-OWNERS sim-world scenarios pass and emit refusal & accountability receipts (single, unowned, multi-owner, empty-owner)', async () => {
  for (const scenario of simWorldScenarios) {
    const { ctx, recorded } = makeContext(1);
    const outcome = await scenario.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(recorded.length).toBeGreaterThanOrEqual(5);
    if (scenario.id === 'KPI-OWN-REFUSE') {
      const refuseEvents = recorded.filter(entry => entry.event === 'sup:kpi-owners-refuse');
      expect(refuseEvents).toHaveLength(5);
      for (const entry of refuseEvents) {
        const rows = entry.data.rows as string[];
        const refused = entry.data.refused as string[];
        expect(rows).toHaveLength(1);
        expect(refused).toHaveLength(4);
        expect(refused.some(line => line.includes('orphan-watch: no owner supervisor'))).toBe(true);
        expect(refused.some(line => line.includes('two-owners-watch: no owner supervisor'))).toBe(true);
        expect(refused.some(line => line.includes('empty-owner-watch: no owner supervisor'))).toBe(true);
      }
    }
    if (scenario.id === 'KPI-OWN-SHIPPED') {
      const shippedEvents = recorded.filter(entry => entry.event === 'sup:kpi-owners-shipped');
      expect(shippedEvents).toHaveLength(5);
      for (const entry of shippedEvents) {
        expect(entry.data.unownedKpis).toEqual([]);
        expect(entry.data.dup).toEqual([]);
        expect(entry.data.unownedDetectors).toEqual([]);
      }
    }
  }
});
