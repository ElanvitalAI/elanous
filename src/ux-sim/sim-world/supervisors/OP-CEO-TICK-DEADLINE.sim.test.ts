import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldEngine, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OP-CEO-TICK-DEADLINE.js';

test('supervisors/OP-CEO-TICK-DEADLINE sim scenario passes on both engines and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/OP-CEO-TICK-DEADLINE.yaml'), 'utf8')).toContain('id: OP-CEO-TICK-DEADLINE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/OP-CEO-TICK-DEADLINE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/OP-CEO-TICK-DEADLINE']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['OP-CEO-TICK-DEADLINE']);
  for (const engine of ['legacy', 'graph'] as SimWorldEngine[]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-op-deadline-'));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: 'OP-CEO-TICK-DEADLINE', seed: 1, engine, universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(events)).toEqual({ ok: true });
      // Pin every real-entrypoint branch: a premature successful return must not hide a skipped edge.
      expect(events.filter((e) => e.kind === 'op-ceo-tick').map((e) => e.data)).toMatchObject([
        { mode: 'hang', rows: 1, status: 'failed' },
        { mode: 'spent', elapsed: 148_001, rows: 1, status: 'failed', calls: [] },
        { mode: 'remove', elapsed: 130_000 },
        { mode: 'defer', elapsed: 130_001 },
        { mode: 'probe', elapsed: 148_001, rows: 1, status: 'failed', calls: ['lsof'] },
      ]);
      const mutant = events.filter((e) => e.kind === 'op-ceo-tick.mutant');
      expect(mutant).toHaveLength(1);
      expect(mutant[0]!.data).toMatchObject({ violations: expect.any(Number), first: expect.any(String) });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
}, 60_000);
