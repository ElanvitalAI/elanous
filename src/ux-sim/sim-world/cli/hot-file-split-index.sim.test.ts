import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOT_SPLIT_LOG, readHotSplitRows } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hot-file-split-index.js';

test('the index split emits a single seven-day measurement for the board cell', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-index-split-'));
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const recorder = { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) };
  try {
    const context = { universeRoot, recorder } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    const measurement = {
      file: 'src/index.ts', cell: 'HOT-FILE-SPLIT-INDEX-A2A171', before: 60.77, after: 1.08, decreased: true,
    };
    expect(events.filter(event => event.kind === HOT_SPLIT_LOG && event.data.event === 'measured'))
      .toEqual([{ kind: HOT_SPLIT_LOG, data: expect.objectContaining(measurement) }]);
    expect(readHotSplitRows(universeRoot).filter(row => row.kind === 'measured'))
      .toEqual([expect.objectContaining(measurement)]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
