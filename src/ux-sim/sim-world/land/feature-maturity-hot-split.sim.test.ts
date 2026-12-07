import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_ROOT_GRADES } from '../../../maturity/cli-root-grades.js';
import { FEATURE_MATURITY } from '../../../maturity/feature-maturity.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './feature-maturity-hot-split.js';

test('the compatibility registry uses the independently editable CLI grades', () => {
  expect(FEATURE_MATURITY.cliRoot).toBe(CLI_ROOT_GRADES);
});

test('the SimKit scene emits the measured receipt for the board cell', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-maturity-hot-split-'));
  const events: Array<{ kind: string; data: Readonly<Record<string, unknown>> }> = [];
  const ctx = {
    universeRoot,
    recorder: { event: (kind: string, data: Readonly<Record<string, unknown>>) => events.push({ kind, data }) },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(({ data }) => data.event === 'measured')).toEqual([{
      kind: 'feature-overlap.hot-split',
      data: expect.objectContaining({
        cell: 'HOT-FILE-SPLIT-FEATURE-MATURITY-54023C',
        file: 'src/maturity/feature-maturity.ts',
        before: 30.7,
        after: 0.94,
        decreased: true,
      }),
    }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
