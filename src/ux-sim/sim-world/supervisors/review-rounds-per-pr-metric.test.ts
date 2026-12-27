import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-rounds-per-pr-metric.js';
import type { SimWorldScenarioContext } from '../types.js';

test('cleans up after a KPI failure and passes again in the same process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-rounds-scene-'));
  const originalState = process.env.ELANOUS_STATE_DIR;
  let inject = true;
  const ctx = {
    universeRoot: root,
    recorder: { event(kind: string) { if (inject && kind === 'c2.verified') throw new Error('injected KPI failure'); } },
  } as unknown as SimWorldScenarioContext;
  try {
    await expect(simWorldScenarios[0]!.run(ctx)).rejects.toThrow('injected KPI failure');
    expect(readdirSync(root)).toEqual([]);
    expect(process.env.ELANOUS_STATE_DIR).toBe(originalState);
    inject = false;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(readdirSync(root)).toEqual([]);
    expect(process.env.ELANOUS_STATE_DIR).toBe(originalState);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
