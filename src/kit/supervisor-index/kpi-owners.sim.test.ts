// KPI-OWNERS-DETECTORS-DISPOSITION — focused sim-world verification covering:
//  - owned (1 owner) detector registers,
//  - unowned, unknown-owner, multi-owner (2 primaries), and empty-owner detectors are refused & recorded in receipt,
//  - exception fire case/card attribution + burst KPI incident lifecycle + shipped-tree zero-orphan accountability.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/kpi-owners.js';
import { accountability } from './owners.js';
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

for (const scenario of simWorldScenarios) {
  test(`KPI-OWNERS ${scenario.id} emits refusal & accountability receipts`, async () => {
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
  });
}

test('liaison-derived spaces keep shared KPIs disjoint and caller graphs are not detectors', () => {
  const { ctx } = makeContext(1);
  const put = (path: string, text: string) => { const file = join(ctx.universeRoot, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  put('graphs/loop-agents/mk/agent.yaml', 'identity: { id: mk, address: MK-COORD }\nkpis: [{ name: shared }]\n');
  put('graphs/loop-agents/ux/agent.yaml', 'identity: { id: ux, address: UX-COORD }\nkpis: [{ name: shared }]\n');
  put('graphs/policies/liaison-map.yaml', 'actors:\n  MK-COORD: { up: MK }\n  UX-COORD: { up: UX }\n');
  put('graphs/triggers/caller.yaml', [
    'graph_id: caller',
    'version: 1',
    'entry_node: tick',
    'terminal_nodes: [done]',
    'nodes:',
    '  - { node_id: tick, kind: agent, recipe: handler:caller, max_visits: 1 }',
    '  - { node_id: done, kind: gate, max_visits: 1 }',
    'edges:',
    '  - { from: tick, on: outcome, map: { ok: done } }',
    '',
  ].join('\n'));
  put('graphs/triggers/unowned.yaml', 'graph_id: unowned\nloop: { owner: OP }\n');
  put('graphs/triggers/only-id.yaml', 'graph_id: only-id\n');
  put('graphs/triggers/bad-nodes.yaml', 'graph_id: bad-nodes\nversion: 1\nentry_node: tick\nterminal_nodes: [done]\nnodes: invalid\n');
  const result = accountability(ctx.universeRoot);
  expect(result.duplicateOwnerKpis).toEqual([]);
  expect(result.unownedDetectors).toEqual(['bad-nodes', 'only-id', 'unowned']);
  expect(result.detectors.find(d => d.graph === 'caller')).toBeUndefined();
  expect(result.detectors.filter(d => d.graph === 'only-id' || d.graph === 'bad-nodes').every(d => !d.ok)).toBe(true);
  put('graphs/policies/liaison-map.yaml', 'actors:\n  MK-COORD: { up: MK }\n  UX-COORD: { up: MK }\n');
  expect(accountability(ctx.universeRoot).duplicateOwnerKpis).toEqual([{ kpi: 'shared', owners: ['mk', 'ux'] }]);
});
