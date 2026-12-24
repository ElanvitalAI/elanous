import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SIM_WORLD_PACK_ROOT, runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-9BB300B176ED60433B78-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('main, repaired and repair-removed REPL tests produce observed receipts', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event(_name: string, value: unknown) { events.push(value); } } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
}, 300_000);

test('the supervisors pack discovers and runs the proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repl-proof-pack-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-FU-MAIN-9BB300B176ED60433B78-PROOF',
      runDir: root, packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    expect(result.rows, JSON.stringify(result.rows)).toHaveLength(1);
    expect(result.rows[0]!.verdict, JSON.stringify(result.rows)).toBe('pass');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300_000);
