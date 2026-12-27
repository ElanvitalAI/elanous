import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveAgentDefs, liveCaps, livePhasePolicy, phaseTickBegin, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './dsp-kpi-pickable-honest.js';

test('supervisors/DSP-KPI-PICKABLE-HONEST sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/dsp-kpi-pickable-honest.yaml'), 'utf8')).toContain('id: DSP-KPI-PICKABLE-HONEST');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/dsp-kpi-pickable-honest.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/DSP-KPI-PICKABLE-HONEST']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['DSP-KPI-PICKABLE-HONEST']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-dsp-honest-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'DSP-KPI-PICKABLE-HONEST', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('DSP-KPI-PICKABLE-HONEST: DSP phase.targets binds ready_to_claim_per_hour_min to eln phase lands_per_hour', () => {
  const defs = liveAgentDefs(livePhasePolicy());
  expect(defs.subs.find(s => s.actor === 'DSP')?.targets).toEqual({ ready_to_claim_per_hour_min: 'lands_per_hour' });
  const root = mkdtempSync(join(tmpdir(), 'sim-dsp-phase-'));
  try {
    const t0 = new Date('2026-12-17T08:00:00Z');
    const unreadable = phaseTickBegin('DSP', { ready_to_claim_per_hour_min: 50 }, { stateRoot: root, now: t0 });
    expect(unreadable.policies.ready_to_claim_per_hour_min).toBe(50);

    const policy = livePhasePolicy();
    const res = decideSet({ phase: 'SURGE', land: 7, green: 7, budgets: {}, by: 'OP', why: 'DSP KPI scene' }, policy, standingTargets(), liveCaps(policy), t0);
    if (!res.row) throw new Error('expected SURGE phase row');
    appendRow(root, res.row);
    const active = phaseTickBegin('DSP', { ready_to_claim_per_hour_min: 50 }, { stateRoot: root, now: new Date(t0.getTime() + 60_000) });
    expect(active.policies.ready_to_claim_per_hour_min).toBe(7);

    // Corrupted ledger falls back without throwing or inventing 0
    mkdirSync(join(root, 'op-phase'), { recursive: true });
    writeFileSync(join(root, 'op-phase', 'ledger.jsonl'), '{broken');
    const broken = phaseTickBegin('DSP', { ready_to_claim_per_hour_min: 50 }, { stateRoot: root, now: new Date(t0.getTime() + 120_000) });
    expect(broken.policies.ready_to_claim_per_hour_min).toBe(50);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
