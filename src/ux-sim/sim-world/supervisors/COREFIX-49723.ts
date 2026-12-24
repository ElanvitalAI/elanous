import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49723',
  title: 'Seat-cell formation describes the source snapshot, not an arrival window',
  async run() {
    const base = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!base) throw new Error('C1: expected shipped TC organ, observed unavailable');
    const spec = { ...base, form: { ...base.form, source: 'seat-cells:TC', windowMin: 10, unitsAtLeast: 2 } };
    const now = new Date('2026-12-09T08:00:00.000Z');
    const old = [{ id: 'old-1', since: '2026-12-09T07:00:00.000Z' }, { id: 'old-2', since: '2026-12-09T07:10:00.000Z' }];
    const facts = { members: { convener: 'up' as const, doctor: 'up' as const }, hands: null };
    const formed = await organTick(spec, null, { ...facts, pending: old }, emptyBoard(), now);
    const dormant = await organTick(spec, null, { ...facts, pending: old.slice(0, 1) }, emptyBoard(), now);
    const ordinarySpec = { ...spec, form: { ...spec.form, source: 'land-ledger-refused' } };
    const recent = { id: 'recent', since: '2026-12-09T07:55:00.000Z' };
    const ordinary = await organTick(ordinarySpec, null, { ...facts, pending: [old[0]!, recent] }, emptyBoard(), now);
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const convene = formed.moves.find(m => m.kind === 'convene');
    check('C1', { phase: 'active', units: ['old-1', 'old-2'], why: '2 units in seat-cells snapshot ≥ 2' },
      { phase: formed.state.phase, units: convene?.units, why: convene?.why });
    check('E1', { phase: 'dormant', line: 'dormant · 1 unit(s) in seat-cells snapshot < 2', ordinary: 'dormant · 1 unit(s) in 10m < 2' },
      { phase: dormant.state.phase, line: dormant.line, ordinary: ordinary.line });
    check('U1', { organ: 'tc', source: 'seat-cells:TC', units: ['old-1', 'old-2'], why: '2 units in seat-cells snapshot ≥ 2' },
      { organ: formed.state.organ, source: spec.form.source, units: convene?.units, why: convene?.why });
    if (errors.length) throw new Error(errors.join('\u2028'));
    return { ok: true };
  },
}];
