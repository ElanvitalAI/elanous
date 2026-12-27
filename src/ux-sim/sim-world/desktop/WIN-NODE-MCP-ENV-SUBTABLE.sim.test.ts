import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { createSimWorldRecorder } from '../recorder.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-NODE-MCP-ENV-SUBTABLE.js';

for (const engine of ['legacy', 'graph'] as const) test(`WIN-NODE-MCP-ENV-SUBTABLE scene drives doctor --fix and its mutation stays red (${engine})`, async () => {
  const events: string[] = [];
  const recorderBase = createSimWorldRecorder({ dir: join(tmpdir(), `win-node-mcp-subtable-${process.pid}-${engine}`), world: 'desktop', scenario: 'WIN-NODE-MCP-ENV-SUBTABLE', engine, seed: 1 });
  const recorder: SimWorldScenarioContext['recorder'] = {
    ...recorderBase,
    event(name, data) { events.push(name); recorderBase.event(name, data); },
  };
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine, seed: 1, universeRoot: '',
      random: () => 0, device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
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
