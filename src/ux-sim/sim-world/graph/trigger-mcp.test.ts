// TRIGGER-MCP — kernel-free run on both engines, seeds 1–5 (same code the kernel runs via `sim world run graph --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './trigger-mcp.js';
import expectTable from '../../worlds/expect/graph.json';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('TRIGGER-MCP is listed in the graph pack and green in the expect table', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['TRIGGER-MCP']);
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/sim-world-graph.yaml'), 'utf8')) as {
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(
    pack.scenarios
      .filter((r) => r.module === 'src/ux-sim/sim-world/graph/trigger-mcp.ts')
      .map((r) => r.id),
  ).toEqual(['TRIGGER-MCP']);
  expect(
    (expectTable as { entries: Record<string, { expect: string }> }).entries['graph/TRIGGER-MCP']?.expect,
  ).toBe('green');
});

for (const engine of ['graph', 'legacy'] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`TRIGGER-MCP on ${engine} · seed ${seed}: inbound PAT + subscribed notifications + first-firing gate + registry ledger`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), `tmcp-${engine}-${seed}-`));
      roots.push(universeRoot);
      const events: Array<{
        k: string;
        d: { engine: string; seed: number; asks: number; ledgerRows: number; inboundRows: number; subscribedRows: number; runs: number };
      }> = [];
      const ctx = {
        world: 'graph',
        scenarioId: 'TRIGGER-MCP',
        seed,
        engine,
        universeRoot,
        recorder: { event: (k: string, d: never) => { events.push({ k, d }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      };
      expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
      expect(events).toEqual([
        {
          k: 'trigger-mcp:seed',
          d: {
            engine,
            seed,
            asks: 5,
            ledgerRows: 13,
            inboundRows: 8,
            subscribedRows: 5,
            runs: 6,
          },
        },
      ]);
    });
  }
}
