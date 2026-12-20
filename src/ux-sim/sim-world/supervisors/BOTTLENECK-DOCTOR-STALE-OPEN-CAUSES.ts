import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doctorHome, verify, type Episode } from '../../../kit/bottleneck-doctor/cycle.js';
import { decide, draft, MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-DOCTOR-STALE-OPEN-CAUSES',
  title: 'Stale land causes recover independently of global throughput',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'doctor');
    const config = loadDoctor();
    const { policy, risk, targets, owners } = config;
    const now = Date.parse('2026-12-18T05:00:00Z');
    const phase = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'board replay' },
      phase, standingTargets(), liveCaps(phase), new Date(now - MINUTE));
    if (!set.ok) return { ok: false, diff: JSON.stringify(set), reason: 'phase setup refused' };
    appendRow(root, set.row);
    mkdirSync(doctorHome(root), { recursive: true });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const state = join(doctorHome(root), 'state.json');
    const episodes = ['land-ratchet', 'land-merge-conflict'].map((cause_key, i) => {
      const opened = now - [2047, 2098][i]! * MINUTE;
      // Persist the old wire format independently of today's draft builder.
      return { cause_key, id: cause_key, stage: 'land', metric: 'lands_per_hour', below: true, bound: 50,
        verify: 'lands_per_hour>=50', action: 'repair', owner: 'TRAIN-MANAGER', score: 1, opened,
        due_at: new Date(opened + policy.due_min * MINUTE).toISOString(), state: 'failed', checked: opened,
        failures: policy.failures_before_card, hosts: [] } satisfies Episode;
    });
    writeFileSync(state, JSON.stringify({ episodes, missed: 0, sample: null }));
    const settled: string[] = [];
    const ports = { prescribe() {}, notice() {}, settle(row: Episode) { settled.push(row.cause_key); } };
    // Board replay: 4 refusals vs the first actionable count of 5.
    for (const [lands, conflicts] of [[1, 5], [30, 5], [50, 5], [1, 4]] as const) {
      const rows = [...Array(4).fill('ratchet-preflight'), ...Array(conflicts).fill('merge-conflict')];
      writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), rows.map(cls =>
        JSON.stringify({ event: 'refused', cls, at: new Date(now).toISOString() })).join('\n'));
      const obs = await observe(root, now, config, { idle: async () => null, jobKindZeroSuccess: async () => [], env: { NODE_ENV: 'test' as const } });
      const facts = { ...obs, metrics: { lands_per_hour: lands, 'target:lands_per_hour': obs.metrics['target:lands_per_hour'] ?? null,
        'land-ratchet': obs.metrics['land-ratchet'] ?? null, 'land-merge-conflict': obs.metrics['land-merge-conflict'] ?? null } };
      verify(root, facts, policy, ports);
      const open = (JSON.parse(readFileSync(state, 'utf8')).episodes as Episode[]).filter(r => r.state !== 'verified');
      const selected = decide(facts, policy, risk, targets, owners).candidates[0];
      ctx.recorder.event('doctor.verify', { lands, conflicts, open, settled: [...settled], selected });
      if (settled[0] !== 'land-ratchet' || (conflicts === 5 && (open.length !== 1 || open[0]?.cause_key !== 'land-merge-conflict')))
        return { ok: false, diff: JSON.stringify({ settled, open, selected }), reason: 'only ratchet should close below threshold, independent of lands' };
      if (lands === 1 && conflicts === 5 && draft(selected, now, policy)?.verify !== 'land-merge-conflict<5')
        return { ok: false, diff: JSON.stringify(selected ?? null), reason: 'new prescription must name the refusal count' };
      if (obs.metrics['target:lands_per_hour'] !== 30 || (lands >= 30 && selected)) return { ok: false, diff: JSON.stringify({ settled, open, selected }), reason: 'phase target ignored' };
      if (conflicts === 4 && (open.some(r => now - r.opened > 360 * MINUTE) || settled[1] !== 'land-merge-conflict'
        || selected?.cause_key === 'land-merge-conflict' || selected?.cause_key === 'land-ratchet'))
        return { ok: false, diff: JSON.stringify({ settled, open, selected }), reason: 'stale cause remained or was prescribed again' };
    }
    return { ok: true };
  },
}];
