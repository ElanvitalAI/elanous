import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF.js';
import { TAIL_SELECTION } from './GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF.fixture.js';

const ID = 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF';

test(`supervisors/${ID}: both engines pass the registered supervisor and fail with tail selection disabled`, async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${ID}.yaml`), 'utf8')).toContain(`id: ${ID}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${ID}.json`), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.[`supervisors/${ID}`]?.expect).toBe('green');
  expect(readFileSync(join(root, 'scripts/release-loop/desktop-daily.ts'), 'utf8').split(TAIL_SELECTION)).toHaveLength(2);
  expect(simWorldScenarios.map((s) => s.id)).toEqual([ID]);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-clear-49212-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: ID, seed: 1, engine: 'legacy', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const placements = events.filter((e) => e.kind === 'clear-49212.placement').map((e) => e.data as { mode: string; rows: { engine: string; actual: string }[] });
    expect(placements.map((p) => [p.mode, p.rows.map((r) => `${r.engine}:${r.actual}`).join(',')])).toEqual([
      ['intact', 'legacy:pass,graph:pass'], ['tail-off', 'legacy:fail,graph:fail'],
      ['intact', 'legacy:pass,graph:pass'], ['tail-off', 'legacy:fail,graph:fail'],
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 300_000);
