import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hot-file-split-land-graph.js';

test('the land graph split emits the board cell measurement through SimKit', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-graph-split-'));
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
        cell: 'HOT-FILE-SPLIT-LAND-GRAPH-0D9AC6',
        before: 42.15,
        after: 1.8,
        decreased: true,
      }),
    }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
