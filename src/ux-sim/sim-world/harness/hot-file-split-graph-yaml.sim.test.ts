import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hot-file-split-graph-yaml.js';

test('the graph YAML split emits the board cell measurement through SimKit', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-graph-yaml-split-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const recorder = { event: (kind: string, data: unknown) => events.push({ kind, data }) };
  try {
    const scene = simWorldScenarios[0]!;
    const ctx = { universeRoot, recorder } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    const measurements = events.filter(({ data }) => (data as { event?: string }).event === 'measured');
    expect(measurements).toEqual([{
      kind: 'feature-overlap.hot-split',
      data: expect.objectContaining({
        cell: 'HOT-FILE-SPLIT-GRAPH-YAML-8B3610',
        before: 14.95,
        after: 2.1,
        decreased: true,
      }),
    }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
