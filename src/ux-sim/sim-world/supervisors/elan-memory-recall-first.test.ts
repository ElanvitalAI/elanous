// ELAN-MEMORY-RECALL-FIRST sim scene under bun test — the pack row in sim-world-supervisors.yaml runs the same module
// through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { runRecallFirst, simWorldScenarios } from './elan-memory-recall-first.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), 'sim-recall-first-')); dirs.push(d); return d; };

test('ELAN-MEMORY-RECALL-FIRST · scene green through the sim-world door', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    world: 'supervisors', scenarioId: 'ELAN-MEMORY-RECALL-FIRST', seed: 1, engine: 'legacy', universeRoot: fresh(),
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['ELAN-MEMORY-RECALL-FIRST']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.some((e) => e.kind === 'elan-memory-recall-first')).toBe(true);
});

test('real recall door: re-infection hit · mutation partial · miss · inputs outside the done-when never answer', () => {
  const { rows, error } = runRecallFirst(fresh());
  expect(error).toBeUndefined();
  expect(rows).toEqual([
    { step: 'R3-empty', kind: 'miss' },
    { step: 'R1-reinfection', kind: 'hit', key: 'queue:car-left-queue:unloaded', grade: 'auto' },
    { step: 'R2-mutation', kind: 'partial', key: 'queue:car-left-queue:unloaded', grade: 'auto' },
    { step: 'R3-other-zone', kind: 'miss' },
    { step: 'R4-non-t-memory', kind: 'miss' },
    { step: 'R4-failure-only', kind: 'miss' },
    { step: 'R4-dormant', kind: 'miss' },
    { step: 'R4-dormant-control', kind: 'hit', key: 'loop:old-tick:stale-build', grade: 'auto' },
    { step: 'R4-same-cause-other-zone', kind: 'miss' },
  ]);
});
