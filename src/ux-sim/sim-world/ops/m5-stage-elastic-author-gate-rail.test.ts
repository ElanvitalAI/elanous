import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './m5-stage-elastic-author-gate-rail.js';

async function runScene(): Promise<Readonly<Record<string, unknown>>> {
  const universeRoot = mkdtempSync(join(tmpdir(), 'm5-stage-slots-'));
  const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(result)).toEqual({ ok: true });
    return events.find(e => e.kind === 'stage-slots.author-gate-rail')?.data ?? {};
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}

test('M5 records the resized live author concurrency and completion signal', async () => {
  const data = await runScene();
  expect(data.peaks).toEqual([2, 2, 3]);
  const signal = data.authorSignal as { stage?: string; cap?: number; done?: number; waitMinutes?: number[] } | undefined;
  // 출처: #50193 — the published author cap resizes to 3.
  expect(signal).toMatchObject({ stage: 'author', cap: 3 });
  // 출처: #50193 — a completion signal must record at least one completed synthetic goal.
  expect(signal?.done).toBeGreaterThan(0);
  expect(signal?.waitMinutes).toHaveLength(12);
});

test('M5 records all three rows of the rendered stage slots table', async () => {
  const data = await runScene();
  expect(data.table).toBeString();
  expect(data.table).toMatch(/^authoring\s+10\s+10\s+2→3\s/mu);
  expect(data.table).toMatch(/^gate\s+3\s+11\s+1→3\s/mu);
  expect(data.table).toMatch(/^rail\s+3\s+11\s+1→3\s/mu);
});
