import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-cap-one-source.js';
import type { SimWorldScenarioContext } from '../types.js';

test('review cap scene exercises real ticks and the retired-reference check', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-cap-scene-'));
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(e => e.kind === 'review-cap.tick').map(e => e.data.started)).toEqual([20, 7, 3]);
    expect(events.find(e => e.kind === 'review-cap.retired-references')?.data.hits).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
