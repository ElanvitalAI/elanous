import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RUN-RESULT-CARD-THREE-DOORS-PROOF.js';

test('browser result card: real chat clicks persist three drafts and closed doors refuse writes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-result-card-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ cards: 1, recipe: 1, weave: 1, video: 1 }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
