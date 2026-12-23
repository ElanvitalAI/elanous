import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-NODE-MCP-ENV-SUBTABLE.js';

for (const engine of ['legacy', 'graph'] as const) test(`WIN-NODE-MCP-ENV-SUBTABLE scene drives doctor --fix and its mutation stays red (${engine})`, async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine, seed: 1, universeRoot: '',
      random: () => 0, device: () => { throw new Error('no device'); }, recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['win.node.mcp-env-subtable.fixed', 'win.node.mcp-env-subtable.mutation']);
});

test('registered Windows MCP env subtable scene passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'win-node-mcp-subtable-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'WIN-NODE-MCP-ENV-SUBTABLE',
      stateRoot, runId: 'subtable', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
